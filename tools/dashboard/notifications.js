const choices=[['needs-owner','Needs you'],['banner','Warnings'],['goal-ended','Goals ending'],['idle','Idle'],['escalation','Superagent escalations']];
const localKey='hf-notification-device';

export function notificationSettings(ownerHeaders){
  const get=id=>document.getElementById(id);
  const push=get('notification-push'),dialog=get('notifications'),message=get('notification-message'),devices=get('notification-devices');
  const enrollment=get('notification-enable'),enable=enrollment.querySelector('button'),name=get('notification-name');
  const supported=window.isSecureContext&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
  let registration,worker,settings,busy=false,owner=false,revision=0,current;
  try{current=localStorage.getItem(localKey);}catch{/* Settings still work in this page. */}

  async function request(change){
    const response=await fetch('/api/notifications',{headers:{...ownerHeaders(),...(change?{'Content-Type':'application/json'}:{})},
      ...(change?{method:'POST',body:JSON.stringify(change)}:{}),signal:AbortSignal.timeout(15000)});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(result.problem??'The dashboard could not save notification settings.');
    return result;
  }

  const element=(tag,text)=>{
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    return node;
  };
  function render(){
    enrollment.hidden=!supported||!settings||settings.devices.some(device=>device.id===current);
    enable.disabled=busy||!registration||!settings||Notification.permission==='denied';
    name.disabled=busy;
    if(!settings){devices.replaceChildren();return;}
    devices.replaceChildren(...settings.devices.map(device=>{
      const field=element('fieldset');
      field.disabled=busy;
      field.append(element('legend',device.label));
      for(const [kind,text] of choices){
        const label=element('label'),input=element('input');
        input.type='checkbox';input.checked=device.kinds.includes(kind);input.dataset.focusKey=device.id+':'+kind;
        input.addEventListener('change',()=>{
          const kinds=input.checked?[...device.kinds,kind]:device.kinds.filter(value=>value!==kind);
          void run(()=>request({kind:'preferences',id:device.id,kinds}));
        });
        label.append(input,text);field.append(label);
      }
      // Pushes name the goal and its need; a phone whose lock screen others see can keep the text generic (#955).
      const privacy=element('label'),hide=element('input');
      hide.type='checkbox';hide.checked=!!device.privateText;hide.dataset.focusKey=device.id+':private';
      hide.addEventListener('change',()=>void run(()=>request({kind:'preferences',id:device.id,kinds:device.kinds,privateText:hide.checked})));
      privacy.append(hide,'Hide goal names on the lock screen');field.append(privacy);
      const remove=element('button','Remove device');
      remove.type='button';remove.className='secondary';
      remove.addEventListener('click',()=>void run(async()=>{
        const result=await request({kind:'remove',id:device.id});
        if(device.id===current){
          current=undefined;
          try{localStorage.removeItem(localKey);}catch{/* Current-page state is sufficient. */}
          try{await (await registration?.pushManager.getSubscription())?.unsubscribe();}catch{/* The server has removed it. */}
        }
        return result;
      }));
      field.append(remove);
      return field;
    }));
  }

  function readiness(){
    if(!supported)return 'Use a browser with Web Push to enable notifications on this device.';
    if(Notification.permission==='denied')return 'Allow notifications for Crucible in your device settings.';
    if(!registration)return worker?'Preparing notifications…':'The browser could not prepare notifications. Reload and try again.';
    return '';
  }

  async function run(operation){
    if(busy||!owner)return;
    const started=revision,focused=document.activeElement?.dataset.focusKey;
    busy=true;
    message.textContent='';
    try{
      // Start subscribe in the click handler's turn so the browser can show its permission prompt.
      const pending=operation();
      render();
      const result=await pending;
      if(started!==revision)return;
      settings=result;
      if(result.device){
        current=result.device;
        try{localStorage.setItem(localKey,current);}catch{/* Current-page state is sufficient. */}
      }
      message.textContent=readiness();
    }catch(error){
      if(started===revision)message.textContent=error instanceof DOMException?
        readiness()||'The browser could not enable notifications. Check its permissions and try again.':error.message;
    }finally{
      if(started===revision){
        busy=false;render();
        // The rows are drawn anew: the keyboard goes back to its checkbox, unless the owner has moved on meanwhile.
        if(focused&&[document.body,dialog].includes(document.activeElement))
          devices.querySelector(`[data-focus-key="${CSS.escape(focused)}"]`)?.focus();
      }
    }
  }

  // The bell opens the warnings for everyone, and for an owner the settings of the devices that get pushes (#1104).
  get('bell').addEventListener('click',()=>{
    // Under the header, which is two rows high where wide letters need it.
    dialog.style.setProperty('--under-header',document.querySelector('.top').getBoundingClientRect().bottom+'px');
    dialog.showModal();
    settings=undefined;
    void run(()=>request());
  });
  // A tap beside the panel closes it; one that starts on the panel, such as a text selection, does not.
  const beside=event=>{
    const {left,right,top,bottom}=dialog.getBoundingClientRect();
    return event.target===dialog&&(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom);
  };
  let startedBeside=false;
  dialog.addEventListener('pointerdown',event=>{startedBeside=beside(event);});
  dialog.addEventListener('click',event=>{if(startedBeside&&beside(event))dialog.close();});
  get('notification-close').addEventListener('click',()=>dialog.close());
  enable.addEventListener('click',()=>void run(async()=>{
    const key=Uint8Array.from(atob(settings.publicKey.replace(/-/g,'+').replace(/_/g,'/')),bit=>bit.charCodeAt(0));
    const subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
    return request({kind:'subscribe',label:name.value,subscription:subscription.toJSON()});
  }));
  return {setOwner(value){
    if(owner===value)return;
    owner=value;
    revision++;
    push.hidden=!owner;
    if(!owner){settings=undefined;busy=false;dialog.close();render();return;}
    if(supported&&!worker&&!registration){
      worker=navigator.serviceWorker.register('/service-worker.js').then(()=>navigator.serviceWorker.ready);
      void worker.then(value=>{registration=value;},()=>{}).finally(()=>{
        worker=undefined;
        if(dialog.open&&!busy){message.textContent=readiness();render();}
      });
    }
  }};
}
