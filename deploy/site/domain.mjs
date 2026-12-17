// Only published Pages assets are routed here. Never forward cookies or credentials.
export default {
 async fetch(request) {
   const {hostname,pathname}=new URL(request.url);
   if(!["omniwright.in","www.omniwright.in"].includes(hostname) ||
      !["GET","HEAD"].includes(request.method) ||
      !(pathname==="/"||/^\/desktop\/[a-z-]+(?:\.(?:png|css|js|txt))?$/.test(pathname)))return new Response("Not found",{status:404});
   if(hostname==="www.omniwright.in")return Response.redirect("https://omniwright.in"+pathname,308);
   return fetch("https://omniwright-desktop.pages.dev"+pathname,{method:request.method,redirect:"manual"});
 }
};
