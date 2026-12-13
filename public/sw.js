/* 推播通知用的 service worker（2026-12-13）：只收推播、點通知打開網站。
   沒有 fetch handler，不快取任何東西，網頁照舊從網路載入、照舊靠 /api/version 自動更新。
   推播內容見 src/push.js：{title, body, tag}。 */
self.addEventListener("install", function(){ self.skipWaiting(); });
self.addEventListener("activate", function(e){ e.waitUntil(self.clients.claim()); });

self.addEventListener("push", function(e){
  var d = {};
  try{ d = e.data ? e.data.json() : {}; }catch(err){}
  e.waitUntil(self.registration.showNotification(d.title || "五十音字卡", {
    body: d.body || "",
    tag: d.tag || "jplt",
    renotify: true,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: {url: "/"}
  }));
});

self.addEventListener("notificationclick", function(e){
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type: "window", includeUncontrolled: true}).then(function(list){
    for(var i = 0; i < list.length; i++){
      var c = list[i];
      if(new URL(c.url).origin === self.location.origin && "focus" in c){
        c.postMessage({type: "fr"});
        return c.focus();
      }
    }
    return self.clients.openWindow("/");
  }));
});
