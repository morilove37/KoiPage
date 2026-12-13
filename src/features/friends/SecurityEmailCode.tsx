import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {errorMessage} from '@/features/io/io';
import {sendFriendsEmailCode} from './api';

export function SecurityEmailCode({purpose,masked,value,onChange,disabled}:{
  purpose:'password'|'delete'; masked?:string|null; value:string;
  onChange:(value:string)=>void; disabled:boolean;
}) {
  const [seconds,setSeconds]=useState(0);
  const [sending,setSending]=useState(false);
  const [note,setNote]=useState('');
  useEffect(()=>{
    if(!seconds)return;
    const timer=setTimeout(()=>setSeconds(seconds-1),1000);
    return ()=>clearTimeout(timer);
  },[seconds]);
  async function send(){
    if(disabled||seconds||sending)return;
    setSending(true);
    setNote('');
    try{
      await sendFriendsEmailCode({purpose});
      onChange('');
      setSeconds(60);
      setNote('验证码已发送，10 分钟内有效。');
    }catch(error){setNote(errorMessage(error));}
    finally{setSending(false);}
  }
  return <div className="w-full space-y-2 text-sm">
    <p>{purpose==='delete'?'注销账号':'修改密码'}需要验证已绑定邮箱 {masked}</p>
    <div className="flex items-center gap-2">
      <Input aria-label="邮箱验证码" autoComplete="one-time-code" inputMode="numeric"
        placeholder="6 位邮箱验证码" required pattern="[0-9]{6}" maxLength={6}
        value={value} disabled={disabled||sending} className="min-w-0 flex-1"
        onChange={e=>onChange(e.target.value.replace(/[^0-9]/g,''))}/>
      <Button type="button" size="sm" variant="outline" disabled={disabled||sending||seconds>0}
        onClick={send}>{sending?'发送中…':seconds?seconds+' 秒后重发':'发送验证码'}</Button>
    </div>
    {note&&<p role="status" className="text-xs">{note}</p>}
  </div>;
}
