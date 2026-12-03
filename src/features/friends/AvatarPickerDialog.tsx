import {useId,useState,type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {AVATAR_CHOICES,avatarPreset} from './avatar-catalog';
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
      <fieldset disabled={saving} className="grid grid-cols-4 gap-2 sm:grid-cols-6">
        <legend className="sr-only">选择头像</legend>
        {AVATAR_CHOICES.map(item=><PickerTile key={item.id} type="radio" name={group} checked={selected===item.id}
          label={`${item.name} · ${item.work}`} onChange={()=>setSelected(item.id)}>
          <FriendsAvatar avatar={item.id} decorative className="flex size-full rounded-lg"/>
        </PickerTile>)}
      </fieldset>
      {children}
    </div>
  </Dialog>;
}
