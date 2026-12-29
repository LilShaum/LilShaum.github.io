if("serviceWorker"in navigator){window.addEventListener("load",()=>{navigator.serviceWorker.register("/study-app/sw.js",{scope:"/study-app/"})})}
