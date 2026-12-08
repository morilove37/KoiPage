import {useId,useState,type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {AVATAR_GROUPS,avatarPreset} from './avatar-catalog';
import {FriendsAvatar} from './FriendsAvatar';
import {PickerTile} from './PickerTile';

export function AvatarPickerDialog({current,saving,onClose,onConfirm,children}:{current:number;saving:boolean;onClose:()=>void;onConfirm:(avatar:number)=>void;children:ReactNode}){
  const [selected,setSelected]=useState(current);
  const group=useId();
  const preset=avatarPreset(selected);
  return <Dialog open onClose={saving?()=>{}:onClose} title="更换头像" className="animate-fade-in" footer={<>
    <Button type="button" variant="outline" onClick={onClose} disabled={saving}>取消</Button>
    <Button type="button" loading={saving} disabled={saving} onClick={()=>onConfirm(selected)}>保存头像</Button>
  </>}>
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
        <FriendsAvatar avatar={selected} decorative eager className="size-24"/>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{preset.name}</p>
          <p className="truncate text-xs text-muted-foreground">{preset.work}</p>
        </div>
      </div>
      <fieldset disabled={saving} className="min-w-0">
        <legend className="sr-only">选择头像</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-4">
          {AVATAR_GROUPS.map(([studio,items],index)=><section key={studio} aria-labelledby={`${group}-studio-${index}`} className="min-w-0">
            <h3 id={`${group}-studio-${index}`} className="mb-2 text-xs font-medium text-muted-foreground">{studio}</h3>
            <div className="flex flex-wrap gap-2">
              {items.map(item=><div className="w-14 sm:w-[4.25rem]" key={item.id}>
                <PickerTile type="radio" name={group} checked={selected===item.id}
                  label={`${item.name} · ${item.work}`} onChange={()=>setSelected(item.id)}>
                  <FriendsAvatar avatar={item.id} decorative className="flex size-full rounded-lg"/>
                </PickerTile>
              </div>)}
            </div>
          </section>)}
        </div>
      </fieldset>
      {children}
    </div>
  </Dialog>;
}
