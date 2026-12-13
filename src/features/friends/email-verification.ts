import {currentTranslate as t} from '@/lib/i18n';

const origin = 'https://api.koipage.xyz';

export function requestEmailProof(purpose:string):Promise<string> {
  return new Promise((resolve,reject)=>{
    const dialog=document.createElement('dialog');
    dialog.className='fixed m-auto max-w-full rounded-xl border bg-card p-4 text-card-foreground shadow-lg backdrop:bg-black/40';
    const title=document.createElement('h2');
    title.textContent=t('friends.verifyTitle');
    title.className='font-semibold';
    dialog.setAttribute('aria-label',title.textContent);
    const status=document.createElement('p');
    status.className='my-2 text-sm text-muted-foreground';
    status.setAttribute('role','status');
    status.textContent=t('friends.verifyHint');
    const frame=document.createElement('iframe');
    frame.title='Cloudflare Turnstile';
    frame.width='320';
    frame.height='100';
    frame.sandbox.add('allow-scripts','allow-same-origin');
    const cancel=document.createElement('button');
    cancel.type='button';
    cancel.className='float-right rounded-lg border px-4 py-2 text-sm hover:bg-muted';
    cancel.textContent=t('friends.verifyCancel');
    dialog.append(title,status,frame,cancel);
    document.body.append(dialog);
    const timer=window.setTimeout(()=>finish(),120000);
    function finish(token?:string,cancelled=false){
      window.clearTimeout(timer);
      window.removeEventListener('message',receive);
      dialog.remove();
      if(token)resolve(token);
      else reject(new Error(t(cancelled?'friends.verifyCancelled':'friends.verifyFailed')));
    }
    function receive(event:MessageEvent){
      if(event.origin!==origin||event.source!==frame.contentWindow||event.data?.type!=='koipage-email-proof')return;
      const token=event.data.token;
      finish(typeof token==='string'&&token.length<=2048?token:undefined);
    }
    cancel.onclick=()=>finish(undefined,true);
    dialog.oncancel=event=>{event.preventDefault();finish(undefined,true);};
    frame.onerror=()=>finish();
    window.addEventListener('message',receive);
    dialog.showModal();
    frame.src=origin+'/email-verification?'+new URLSearchParams({purpose,parent:window.location.origin});
  });
}
