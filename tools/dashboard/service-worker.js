// A push names its goal and what it needs, and opens that goal (#955). Only a dashboard path is followed.
const dashboardPath=url=>{
  try{
    const target=new URL(typeof url==='string'?url:'/',self.location.origin);
    return target.origin===self.location.origin?target.pathname+target.search+target.hash:'/';
  }catch{return '/';}
};

self.addEventListener('push',event=>{
  let message;
  try{message=event.data?.json();}catch{/* A malformed message opens the dashboard with a generic notification. */}
  const valid=typeof message?.body==='string'&&typeof message.url==='string';
  event.waitUntil(self.registration.showNotification(valid&&typeof message.title==='string'?message.title:'Crucible',{
    body:valid?message.body:'Crucible has an update.',
    icon:'/icon-192.png',
    data:{url:valid?dashboardPath(message.url):'/'},
  }));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const target=new URL(dashboardPath(event.notification.data?.url),self.location.origin).href;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const open=windows.find(client=>client.url===target)??windows.find(client=>new URL(client.url).origin===self.location.origin);
    if(!open)return self.clients.openWindow(target);
    // Focus first, while the click still counts as the owner's; a window this worker does not control opens the goal in a new one.
    await open.focus().catch(()=>{});
    if(open.url===target)return;
    const moved=await open.navigate?.(target).catch(()=>null);
    if(!moved)return self.clients.openWindow(target);
  })());
});
