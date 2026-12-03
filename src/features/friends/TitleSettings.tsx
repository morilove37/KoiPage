import {useState} from 'react';
import {useToast} from '@/components/Toast';
import {Input} from '@/components/ui/input';
import {errorMessage} from '@/features/io/io';
import * as api from './api';
import {PickerTile} from './PickerTile';
import {TitleBadge} from './TitleBadge';
import type {FriendTitle,TitleState} from './types';

/** 把服务端返回的状态翻成昵称旁实际显示的两枚徽章（管理员在前）。 */
export function visibleTitles(state: TitleState | null): FriendTitle[] {
  if (!state) return [];
  const admin = state.badges.find(badge => badge.id === 'admin');
  const contributor = state.badges.find(badge => badge.id === 'contributor');
  const titles: FriendTitle[] = [];
  if (admin?.unlocked && admin.visible) titles.push('admin');
  if (contributor?.unlocked && state.worn === 'contributor') titles.push('contributor');
  return titles;
}

function claimError(error: unknown): string {
  const message = String(error);
  if (message.includes('FRIENDS_TITLE_CODE')) return '兑换码不可用，请确认后重试。';
  if (message.includes('FRIENDS_RATE_LIMIT')) return '操作太频繁，请稍后再试。';
  if (message.includes('FRIENDS_SESSION')) return '登录已失效，请重新登录后再试。';
  if (message.includes('FRIENDS_NETWORK')) return '网络中断，兑换未完成，请恢复连接后重试。';
  return errorMessage(error) || '兑换未完成，请稍后重试。';
}

function saveError(error: unknown): string {
  const message = String(error);
  if (message.includes('FRIENDS_RATE_LIMIT')) return '操作太频繁，请稍后再试。';
  if (message.includes('FRIENDS_SESSION')) return '登录已失效，请重新登录后再试。';
  if (message.includes('FRIENDS_TITLE_LOCKED')) return '这个头衔尚未解锁，无法开启显示。';
  if (message.includes('FRIENDS_NETWORK')) return '网络中断，设置未保存，请恢复连接后重试。';
  return errorMessage(error) || '设置未保存，请稍后重试。';
}

type TitlePatch = {showAdmin?: boolean; worn?: TitleState['worn']};

interface TitleActionsOptions {
  state: TitleState | null;
  disabled: boolean;
  onState: (state: TitleState) => void;
  onSaved: () => void;
}

export function useTitleActions({state, disabled, onState, onSaved}: TitleActionsOptions) {
  const toast = useToast();
  const [pending, setPending] = useState<'claim' | 'save' | null>(null);
  const busy = disabled || pending !== null;

  async function claim(code: string) {
    const value = code.trim();
    if (!value || busy) return false;
    setPending('claim');
    try {
      const result = await api.friendsTitleClaim(value);
      if (result.state) onState(result.state);
      toast(
        result.duplicate
          ? '这枚兑换码已经兑换过了，头衔继续有效。'
          : result.alreadyOwned
            ? '你已拥有恋页贡献者，这枚兑换码没有消耗，可以转赠好友。'
            : '已解锁恋页贡献者。',
      );
      onSaved();
      return true;
    } catch (cause) {
      toast(claimError(cause));
      return false;
    } finally {
      setPending(null);
    }
  }

  async function save(patch: TitlePatch) {
    if (!state || busy) return;
    const previous = state;
    // 先按用户操作更新界面，服务端拒绝时再退回上一次确认的状态。
    onState({
      ...state,
      worn: patch.worn ?? state.worn,
      badges: state.badges.map(badge =>
        badge.id === 'admin' && patch.showAdmin !== undefined ? {...badge, visible: patch.showAdmin} : badge,
      ),
    });
    setPending('save');
    try {
      const next = await api.friendsTitleSave(patch);
      if (next) onState(next);
      onSaved();
    } catch (cause) {
      onState(previous);
      toast(saveError(cause));
    } finally {
      setPending(null);
    }
  }

  return {busy, claiming: pending === 'claim', claim, save};
}

export function TitleRedemption({disabled,claiming,onClaim}:{
  disabled:boolean;claiming:boolean;onClaim:(code:string)=>Promise<boolean>;
}){
  const [code,setCode]=useState('');
  return <form className="self-start" aria-busy={claiming} onSubmit={async event=>{
    event.preventDefault();
    if(await onClaim(code))setCode('');
  }}>
    <Input
      aria-label="兑换码"
      placeholder="兑换码"
      enterKeyHint="done"
      autoComplete="off"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      value={code}
      maxLength={128}
      onChange={event=>setCode(event.target.value)}
      disabled={disabled&&!claiming}
      readOnly={claiming}
    />
  </form>;
}

export function TitleSettings({state,disabled,onSave}:{
  state:TitleState|null;disabled:boolean;onSave:(patch:TitlePatch)=>void;
}){
  const admin=state?.badges.find(badge=>badge.id==='admin'&&badge.unlocked);
  const contributor=state?.badges.find(badge=>badge.id==='contributor'&&badge.unlocked);
  if(!admin&&!contributor)return null;
  return <fieldset disabled={disabled} className="grid grid-cols-4 gap-2 sm:grid-cols-6">
    <legend className="mb-2 text-sm font-medium">徽章</legend>
    {admin?<PickerTile type="checkbox" label="佩戴管理员" checked={admin.visible}
      onChange={checked=>onSave({showAdmin:checked})}>
      <TitleBadge title="admin" className="koi-title-badge--tile"/>
    </PickerTile>:null}
    {contributor?<PickerTile type="checkbox" label="佩戴恋页贡献者" checked={state?.worn==='contributor'}
      onChange={checked=>onSave({worn:checked?'contributor':'none'})}>
      <TitleBadge title="contributor" className="koi-title-badge--tile"/>
    </PickerTile>:null}
  </fieldset>;
}
