self.addEventListener('push',event=>{
  let message;
  try{message=event.data?.json();}catch{/* A malformed message opens the dashboard with a generic notification. */}
  event.waitUntil(self.registration.showNotification('Crucible',{
    body:message?.url==='/'&&typeof message.body==='string'?message.body:'Crucible has an update.',
    icon:'/icon-192.png',
  }));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    const dashboard=new URL('/',self.location.origin).href;
    const existing=(await self.clients.matchAll({type:'window',includeUncontrolled:true})).find(client=>client.url===dashboard);
    return existing?existing.focus():self.clients.openWindow(dashboard);
  })());
});
