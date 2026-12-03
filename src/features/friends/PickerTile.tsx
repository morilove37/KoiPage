import type {ReactNode} from 'react';

interface PickerTileProps {
  type: 'radio' | 'checkbox';
  name?: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}

export function PickerTile({type,name,label,checked,onChange,children}:PickerTileProps){
  return <label title={label} className="relative block aspect-square cursor-pointer rounded-lg">
    <input type={type} name={name} checked={checked} onChange={event=>onChange(event.target.checked)} aria-label={label} className="peer sr-only"/>
    <span className="block size-full rounded-lg ring-offset-2 ring-offset-card peer-checked:ring-2 peer-checked:ring-primary peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-[-4px] peer-focus-visible:outline-ring peer-disabled:cursor-not-allowed">
      {children}
    </span>
    {checked?<span aria-hidden="true" className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">✓</span>:null}
  </label>;
}
