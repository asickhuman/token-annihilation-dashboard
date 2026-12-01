(function(){
"use strict";
var FLOORS={4:{name:"command",wall:"#f3e7c4",wall2:"#e6d5a6",floor:"#5c3a28",slab:"#4a3020",planks:true,prop:"none",cap:"decisions made here"},
 3:{name:"analytics",wall:"#dceee3",wall2:"#c5dfd0",floor:"#f1e6cf",prop:"rack",cap:"tokens counted daily"},
 2:{name:"research",wall:"#d3dbf0",wall2:"#bcc8e8",floor:"#eee5d0",prop:"rack",cap:"leads in, letters out"},
 1:{name:"studio",wall:"#e6d8f0",wall2:"#d2c0e4",floor:"#f0e5d2",prop:"board",cap:"ideas become assets"}};
var ROSTER=[["Veil PM",4,"veil-pm"],["dr eggbot",4,"dr-eggbot"],["dr eggbot v2",4,"dr-eggbot-v2"],
 ["Token CEO",3,"token-ceo"],["Job Hunt",2,"job-hunt"],["Zonk Bot",1,"zonk-bot"]];
var SHAPES={"veil-pm":["pumpkin","#F9670E"],"dr-eggbot":["teardrop","#FFFFFF"],"dr-eggbot-v2":["teardrop","#E31B23"],"eggy":["teardrop","#E31B23"],"token-ceo":["hex","#14C370"],"job-hunt":["square","#2F6BFF"],"veil-eng":["house","#777777"],"veil-assets":["flower","#FB3499"],"veil-triage":["wedge","#FC2C3E"],"zonk-bot":["cloud","#905AFB"],"model-evals":["sparkle","#1884FC"]};
var ST={working:"#5fbf7f",waiting:"#f0a640",errors:"#e45b5b",resting:"#a9a294"};
function mapStatus(s){return s==="working"?"working":s==="waiting_user"?"waiting":s==="error"?"errors":"resting";}
var cv=document.getElementById("cv"),cx=cv.getContext("2d"),tagsEl=document.getElementById("tags");
var W=0,H=0,DPR=1,U=30,FW=10,FD=6,WALLH=2.4,FH=7.6;
var cam={x:0,y:0,s:1,tx:0,ty:0,ts:1},focusFloor=0,focusBot=null,bots={},log=[],tour=null,t0=performance.now();
var floorOff={1:0,2:0,3:0,4:0},floorA={1:1,2:1,3:1,4:1};
function fmtT(ts){var d=new Date(ts*1000);return d.toLocaleTimeString([], {hour:"numeric",minute:"2-digit"});}
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;"}[c];});}
// ---- iso ----
function iso(x,y,z){return [(x-y)*0.866*U,(x+y)*0.5*U-z*U];}
function fz(f){return (f-1)*FH+floorOff[f];}
function toScr(p){return [(p[0]-cam.x)*cam.s+W/2,(p[1]-cam.y)*cam.s+H/2];}
function P(x,y,z){return toScr(iso(x,y,z));}
function poly(pts,fill,lw){cx.beginPath();pts.forEach(function(p,i){i?cx.lineTo(p[0],p[1]):cx.moveTo(p[0],p[1]);});cx.closePath();
 if(fill){cx.fillStyle=fill;cx.fill();}cx.lineWidth=(lw||1)*Math.max(.6,cam.s*.8);cx.strokeStyle="#3a3128";cx.stroke();}
function box(x,y,z,w,d,h,c,top){
 poly([P(x,y+d,z),P(x+w,y+d,z),P(x+w,y+d,z+h),P(x,y+d,z+h)],shade(c,-.08));
 poly([P(x+w,y,z),P(x+w,y+d,z),P(x+w,y+d,z+h),P(x+w,y,z+h)],shade(c,-.16));
 poly([P(x,y,z+h),P(x+w,y,z+h),P(x+w,y+d,z+h),P(x,y+d,z+h)],top||c);}
function shade(hex,k){var n=parseInt(hex.slice(1),16),r=n>>16,g=n>>8&255,b=n&255;function f(v){return Math.max(0,Math.min(255,Math.round(v+(k<0?v*k:(255-v)*k))));}
 return "rgb("+f(r)+","+f(g)+","+f(b)+")";}
// ---- grain ----
var grain=document.createElement("canvas");grain.width=grain.height=160;(function(){var g=grain.getContext("2d"),id=g.createImageData(160,160);
 for(var i=0;i<id.data.length;i+=4){var v=Math.random()*255;id.data[i]=id.data[i+1]=id.data[i+2]=v;id.data[i+3]=Math.random()*18;}g.putImageData(id,0,0);})();
var grainPat=null;
// ---- bots ----
// Official workstations: floors 1-3 have 6 seats, floor 4 has 2.
// Preferred seats are unique within a floor. Floor 4: Veil PM #0, dr eggbot v2 #1.
// Any extra bot on floor 4 (e.g. original dr eggbot until retirement) gets a side overflow spot.
var SEAT_COUNT={1:6,2:6,3:6,4:2};
var SEAT_PREF={"Veil PM":0,"dr eggbot v2":1,"Eggy":1,"Token CEO":0,"Job Hunt":0,"Zonk Bot":0,"Model Evals":1,"Veil Assets":1,"Veil Eng":0,"Veil Triage":1};
function overflowSlot(f,k){if(f===4)return {x:4.72,y:3.68+k*0.85};return {x:0.95,y:2.4+k*0.8};}
function deskSlot(f,i){var n=SEAT_COUNT[f]||6;if(i>=n)return overflowSlot(f,i-n);if(f===4)return {x:3.0,y:i?4.53:2.83};return {x:1.625+(i%3)*1.5,y:i<3?2.83:4.53};}
function assignSeats(){
 var by={};Object.keys(bots).forEach(function(k){var b=bots[k];(by[b.floor]||(by[b.floor]=[])).push(b);});
 Object.keys(by).forEach(function(fs){
  var f=+fs,list=by[f],n=SEAT_COUNT[f]||6,used={};
  list.forEach(function(b){b.idx=null;var pref=SEAT_PREF[b.name];if(pref!=null&&pref<n&&!used[pref]){b.idx=pref;used[pref]=true;}});
  list.filter(function(b){return b.idx==null;}).sort(function(a,c){return a.name<c.name?-1:a.name>c.name?1:0;}).forEach(function(b){
   var i=0;while(used[i])i++;b.idx=i;used[i]=true;
  });
 });
}
function workSeat(b){return deskSlot(b.floor,b.idx);}
// ---- occupancy ----
// Unique waiting / lounge / wander targets per floor, plus a per-frame separation
// pass, so bots never stack. Lounge formula for idx 0-5 matches the old sofa seats.
var MIN_SEP=0.6;
var WANDER_POIS=[
 {id:"wood-stool",x:9.60,y:0.70},{id:"green-chair",x:9.55,y:1.70},{id:"rug-front",x:8.45,y:2.90},
 {id:"chart-l",x:1.60,y:0.85},{id:"chart-m",x:3.60,y:0.85},{id:"board",x:5.20,y:0.95},
 {id:"aisle",x:7.55,y:4.15},{id:"window",x:0.90,y:1.70},{id:"plant-r",x:8.70,y:4.90},{id:"plant-l",x:1.55,y:5.35}
];
var claims={};
function waitSlot(b){var i=b.idx|0;return {x:6.20+(i%2)*0.75,y:0.70+Math.floor(i/2)*0.80};}
function lounge(b){var i=b.idx|0;return {x:7.75+(i%3)*0.6,y:0.55+Math.floor(i/3)*0.85};}
function claimKey(b,id){return b.floor+"|"+id;}
function releaseClaim(b){if(b.claim){var k=claimKey(b,b.claim);if(claims[k]===b.name)delete claims[k];b.claim=null;}}
function occupiedTooClose(self,x,y){return Object.keys(bots).some(function(k){var o=bots[k];if(o===self||o.floor!==self.floor)return false;var t=spot(o);return Math.hypot(t.x-x,t.y-y)<MIN_SEP-1e-9;});}
function pickWander(b){releaseClaim(b);b.wander=null;var lg=lounge(b),opts=[{id:null,x:lg.x,y:lg.y},{id:null,x:lg.x,y:lg.y}];
 WANDER_POIS.forEach(function(p){if(claims[claimKey(b,p.id)])return;if(occupiedTooClose(b,p.x,p.y))return;opts.push(p);});
 var pick=opts[Math.floor(Math.random()*opts.length)];
 if(pick.id){claims[claimKey(b,pick.id)]=b.name;b.claim=pick.id;}
 return {x:pick.x,y:pick.y};}
function spot(b){if(b.st==="waiting")return waitSlot(b);
 if(b.st==="working"||b.st==="errors")return workSeat(b);
 if(b.st==="resting"){if(b.replay)return workSeat(b);if(b.wander)return b.wander;return lounge(b);}
 return workSeat(b);}
function anchored(b){if(!(b.st==="working"||b.st==="errors"||(b.st==="resting"&&b.replay)))return false;var s=workSeat(b);return Math.hypot(b.x-s.x,b.y-s.y)<=0.03;}
function clampBot(b){if(anchored(b))return;b.x=Math.max(0.35,Math.min(FW-0.35,b.x));b.y=Math.max(0.25,Math.min(FD-0.25,b.y));}
function moveBy(b,dx,dy){if(anchored(b))return;b.x+=dx;b.y+=dy;clampBot(b);}
function wallHit(x,y){return x<0.35||x>FW-0.35||y<0.25||y>FD-0.25;}
function separatePair(a,c){
 var dx=c.x-a.x,dy=c.y-a.y,d=Math.hypot(dx,dy);
 if(d>=MIN_SEP-1e-9)return;
 if(d<1e-4){dx=1;dy=0;d=1;}
 var push=MIN_SEP-d+0.002,ux=dx/d,uy=dy/d,amp=push/2,la=anchored(a),lc=anchored(c);
 if(la&&lc)return;
 // Flip a component if the current direction would drive a bot through a wall and the reverse would not.
 if(wallHit(a.x-ux*amp,a.y-uy*amp)||wallHit(c.x+ux*amp,c.y+uy*amp)){
  if(!wallHit(a.x+ux*amp,a.y-uy*amp)&&!wallHit(c.x-ux*amp,c.y+uy*amp))ux=-ux;
  else if(!wallHit(a.x-ux*amp,a.y+uy*amp)&&!wallHit(c.x+ux*amp,c.y-uy*amp))uy=-uy;
 }
 if(la)moveBy(c,ux*push,uy*push);
 else if(lc)moveBy(a,-ux*push,-uy*push);
 else{moveBy(a,-ux*amp,-uy*amp);moveBy(c,ux*amp,uy*amp);}
 d=Math.hypot(c.x-a.x,c.y-a.y);
 if(d>=MIN_SEP-1e-9)return;
 // Residual (usually a wall clamp ate part of the push): finish along a free axis.
 if(d<1e-4){dx=1;dy=0;d=1;}else{dx=c.x-a.x;dy=c.y-a.y;}
 ux=dx/d;uy=dy/d;push=MIN_SEP-d+0.002;
 if(la)moveBy(c,ux*push,uy*push);
 else if(lc)moveBy(a,-ux*push,-uy*push);
 else if(Math.abs(dx)>=Math.abs(dy)){var s=c.x>=a.x?1:-1,need=MIN_SEP+0.002-Math.abs(c.x-a.x);if(need>0){moveBy(a,-s*need/2,0);moveBy(c,s*need/2,0);}}
 else{var s=c.y>=a.y?1:-1,need=MIN_SEP+0.002-Math.abs(c.y-a.y);if(need>0){moveBy(a,0,-s*need/2);moveBy(c,0,s*need/2);}}
}
function separateBots(){
 var by={};Object.keys(bots).forEach(function(k){var b=bots[k];(by[b.floor]||(by[b.floor]=[])).push(b);});
 Object.keys(by).forEach(function(fs){
  var list=by[fs],iter,i,j;
  for(iter=0;iter<8;iter++){
   for(i=0;i<list.length;i++)for(j=i+1;j<list.length;j++)separatePair(list[i],list[j]);
  }
 });
}
function stepBots(){
 Object.keys(bots).forEach(function(k){var b=bots[k],s=spot(b),dx=s.x-b.x,dy=s.y-b.y,dist=Math.hypot(dx,dy);
  if(dist>0.03){var sp=Math.min(dist,1.6*dtS);b.x+=dx/dist*sp;b.y+=dy/dist*sp;}else{b.x=s.x;b.y=s.y;}
 });
 separateBots();
 Object.keys(bots).forEach(function(k){var b=bots[k],s=spot(b);b.moving=Math.hypot(s.x-b.x,s.y-b.y)>0.03;});
}
// ---- end occupancy ----
// ---- idle life (browser-only animation; no bot runs) ----
// Resting bots wander to couches, chairs, and wall charts — not to workstations.
var RECENT=[];
function pollRecent(){fetch("/office2d/recent.json",{cache:"no-store"}).then(function(r){return r.json();}).then(function(d){RECENT=d.items||[];}).catch(function(){});}
function ago(ts){var m=Math.max(1,Math.round((Date.now()/1000-ts)/60));return m<60?m+"m ago":m<1440?Math.round(m/60)+"h ago":Math.round(m/1440)+"d ago";}
function lifeTick(){var now=performance.now();Object.keys(bots).forEach(function(k){var b=bots[k];
 if(b.replay&&now>b.replay.until)b.replay=null;
 if(b.st!=="resting"){releaseClaim(b);b.wander=null;b.replay=null;return;}
 if(!b.nextWander||now>b.nextWander){b.wander=pickWander(b);b.nextWander=now+9000+Math.random()*16000;}});
 var idle=Object.keys(bots).filter(function(k){var b=bots[k];return b.st==="resting"&&!b.replay;});
 if(idle.length&&RECENT.length&&Math.random()<0.5){var k=idle[Math.floor(Math.random()*idle.length)],mine=RECENT.filter(function(r){return r.bot===k;});
  if(mine.length){var it=mine[Math.floor(Math.random()*Math.min(mine.length,8))];bots[k].replay={text:it.text,ts:it.ts,until:performance.now()+11000};bots[k].nextWander=performance.now()+11000;}}}
function bubble(b,pos,r){var txt="\u2713 "+b.replay.text.replace(/^Closed batch batch-\S+/i,"closed a coding batch").replace(/^Job: /,"");if(txt.length>44)txt=txt.slice(0,43)+"\u2026";var sub=ago(b.replay.ts),fs=Math.round(11*Math.max(.7,cam.s));
 cx.font="700 "+fs+"px 'Courier Prime',monospace";var w=Math.max(cx.measureText(txt).width,cx.measureText(sub).width)+14,h=fs*2.6,x=pos[0]-w-r*0.9,y=pos[1]-r*1.6-h,ax=x+w;
 cx.fillStyle="#fffaf0";cx.strokeStyle="#3a3128";cx.lineWidth=1.2;cx.beginPath();cx.roundRect?cx.roundRect(x,y,w,h,6):cx.rect(x,y,w,h);cx.fill();cx.stroke();
 cx.beginPath();cx.moveTo(ax-12,y+h);cx.lineTo(ax-2,y+h+8);cx.lineTo(ax-2,y+h);cx.closePath();cx.fill();
 var mx=x+w/2;cx.fillStyle="#3a3128";cx.textAlign="center";cx.fillText(txt,mx,y+fs*1.15);cx.fillStyle="#8a7f70";cx.font="400 "+Math.round(fs*.9)+"px 'Courier Prime',monospace";cx.fillText(sub,mx,y+fs*2.25);}
function ensureBot(name){if(bots[name])return bots[name];var r=ROSTER.filter(function(r){return r[0]===name;})[0];
 var f=r?r[1]:4,id=r?r[2]:name.toLowerCase().replace(/\W+/g,"-"),sh=SHAPES[id]||["sphere","#c8a2c8"];
 var b={name:name,id:id,floor:f,idx:0,shape:sh[0],color:sh[1],st:"resting",raw:null,step:"",since:0,ts:0,events:[],x:0,y:0,jump:0};
 bots[name]=b;assignSeats();var s=spot(b);b.x=s.x;b.y=s.y;return b;}
/* roster now comes from /office2d/roster.json (active bots only); static ROSTER is fallback */
function onEvent(e){if(!e||!e.bot)return;var b=ensureBot(e.bot),st=mapStatus(e.status);
 if(st!==b.st||!b.since)b.since=e.ts;if(b.raw==="working"&&e.status==="done")b.jump=1;
 var first=!b.ts;if(e.ts<b.ts){if(!b.events.some(function(x){return x.id===e.id;})){b.events.push(e);log.push(e);}return;}
 b.st=st;b.raw=e.status;b.step=e.step||"";b.ts=e.ts;
 if(first){var sp=spot(b);b.x=sp.x;b.y=sp.y;}
 var tg=tagMap["b"+b.name];if(tg)tg._h=null;
 if(!b.events.some(function(x){return x.id===e.id;})){b.events.push(e);log.push(e);}
 dirty=true;}
// ---- blob drawing ----
function rrPoly(pts,rad){var n=pts.length;cx.moveTo((pts[0][0]+pts[n-1][0])/2,(pts[0][1]+pts[n-1][1])/2);
 for(var k=0;k<n;k++){var a=pts[k],b=pts[(k+1)%n];cx.arcTo(a[0],a[1],b[0],b[1],rad);}cx.closePath();}
function blobPath(shape,r){cx.beginPath();var i,a;
 switch(shape){
 case "pumpkin":cx.ellipse(0,-r*.9,r*1.08,r*.9,0,0,Math.PI*2);break;
 case "hex":rrPoly([[0,-r*2],[r*1.0,-r*1.5],[r*1.0,-r*.5],[0,0],[-r*1.0,-r*.5],[-r*1.0,-r*1.5]],r*.45);break;
 case "teardrop":cx.moveTo(-r*.55,-r*2.0);cx.bezierCurveTo(r*.2,-r*1.95,r*1.0,-r*1.4,r*.95,-r*.8);cx.bezierCurveTo(r*.9,-r*.15,r*.4,0,0,0);cx.bezierCurveTo(-r*.6,0,-r*.95,-r*.4,-r*.9,-r*1.0);cx.bezierCurveTo(-r*.85,-r*1.5,-r*.75,-r*1.8,-r*.55,-r*2.0);cx.closePath();break;
 case "wedge":rrPoly([[-r*.75,-r*2.0],[r*1.15,-r*.45],[r*.5,0],[-r*1.0,-r*.05]],r*.45);break;
 case "flower":for(i=0;i<5;i++){a=i/5*Math.PI*2-Math.PI/2;var px=Math.cos(a)*r*.6,py=-r+Math.sin(a)*r*.6;cx.moveTo(px+r*.52,py);cx.arc(px,py,r*.52,0,Math.PI*2);}cx.moveTo(r*.6,-r);cx.arc(0,-r,r*.6,0,Math.PI*2);break;
 case "cloud":[[-r*.55,-r*.6,r*.6],[r*.55,-r*.6,r*.6],[-r*.3,-r*1.2,r*.6],[r*.35,-r*1.15,r*.58]].forEach(function(c){cx.moveTo(c[0]+c[2],c[1]);cx.arc(c[0],c[1],c[2],0,Math.PI*2);});cx.moveTo(r*.6,-r*.9);cx.arc(0,-r*.9,r*.6,0,Math.PI*2);break;
 case "sparkle":var cy=-r*1.02,T=r*1.1,q=r*.28;cx.moveTo(0,cy-T);cx.quadraticCurveTo(q,cy-q,T,cy);cx.quadraticCurveTo(q,cy+q,0,cy+T);cx.quadraticCurveTo(-q,cy+q,-T,cy);cx.quadraticCurveTo(-q,cy-q,0,cy-T);cx.closePath();break;
 case "house":rrPoly([[-r*.98,0],[r*.98,0],[r*.98,-r*1.15],[0,-r*2.05],[-r*.98,-r*1.15]],r*.3);break;
 case "square":rrPoly([[-r*.95,0],[r*.95,0],[r*.95,-r*1.9],[-r*.95,-r*1.9]],r*.12);break;
 default:cx.arc(0,-r,r,0,Math.PI*2);}}
function vinyl(shape,r,col,lw,sleep){cx.lineJoin="round";
 blobPath(shape,r);cx.lineWidth=lw*1.8;cx.strokeStyle="#3a3128";cx.stroke();cx.fillStyle=col;cx.fill();
 if(shape==="pumpkin"){cx.beginPath();cx.moveTo(-r*.05,-r*1.75);cx.quadraticCurveTo(-r*.1,-r*2.15,r*.25,-r*2.3);cx.lineWidth=Math.max(2,r*.16);cx.lineCap="round";cx.strokeStyle="#3a3128";cx.stroke();cx.lineCap="butt";}
 cx.save();blobPath(shape,r);cx.clip();cx.fillStyle="rgba(255,255,255,.3)";cx.beginPath();cx.ellipse(-r*.45,-r*({wedge:1.3,house:1.25,sparkle:1.3,hex:1.45}[shape]||1.4),r*.15,r*.08,-.6,0,Math.PI*2);cx.fill();cx.restore();
 var ey=-r*({pumpkin:.95,hex:1.0,house:.8,teardrop:.95,wedge:.85,cloud:.9,sparkle:1.02,flower:1.0}[shape]||1.0),exo=r*({teardrop:.12,wedge:.1}[shape]||.05),w=Math.max(r*.2,2.6),h=Math.max(r*.44,5.5),gap=Math.max(r*.18,2);
 [-1,1].forEach(function(k){var x=exo+k*(gap/2+w/2);cx.beginPath();roundRect(x-w/2,ey-h/2,w,h,w/2);cx.fillStyle="#1f1a16";cx.fill();
  cx.beginPath();cx.arc(x+w*.15,ey-h*.22,w*.18,0,Math.PI*2);cx.fillStyle="#fff";cx.fill();});}
function roundRect(x,y,w,h,r){cx.moveTo(x+r,y);cx.arcTo(x+w,y,x+w,y+h,r);cx.arcTo(x+w,y+h,x,y+h,r);cx.arcTo(x,y+h,x,y,r);cx.arcTo(x,y,x+w,y,r);cx.closePath();}
function drawBot(b,now){var z=fz(b.floor),t=now/1000,hop=0,sx=1,sy=1;
 if(b.moving){var ph=(t*5)%1;hop=Math.sin(ph*Math.PI)*0.35;sy=1+Math.sin(ph*Math.PI*2)*0.12;sx=2-sy;}
 else{
  if(b.st==="working"||b.replay){hop=0.47+Math.abs(Math.sin(t*2+b.idx))*0.04;}
  var bob=Math.sin(t*(b.st==="resting"?1.6:2.6)+b.idx*1.7);sy=1+bob*0.06;sx=1-bob*0.05;}
 if(b.jump>0){hop+=Math.sin(b.jump*Math.PI)*0.9;b.jump=Math.max(0,b.jump-dtS*1.4);}
 var base=P(b.x,b.y,z),pos=P(b.x,b.y,z+hop),r=U*0.40*cam.s;
 cx.save();cx.globalAlpha=floorA[b.floor];
 cx.fillStyle="rgba(58,49,40,.15)";cx.beginPath();cx.ellipse(base[0],base[1],r*.9,r*.4,0,0,Math.PI*2);cx.fill();
 cx.translate(pos[0],pos[1]);cx.scale(sx,sy);
 var lg=lounge(b),sleep=(b.st==="resting"&&!b.moving&&!b.replay&&Math.hypot(b.x-lg.x,b.y-lg.y)<0.05);vinyl(b.shape,r,b.color,1.3*Math.max(.6,cam.s*.8),sleep);
 cx.restore();
 cx.save();cx.globalAlpha=floorA[b.floor];cx.font="700 "+Math.round(14*Math.max(.7,cam.s))+"px 'Courier Prime',monospace";cx.fillStyle="#3a3128";cx.textAlign="center";
 if(b.st==="waiting"&&!b.moving){cx.fillStyle="#e0892a";cx.fillText("!",pos[0],pos[1]-r*2.6-Math.abs(Math.sin(t*4))*8*cam.s);}
 if(sleep){for(var i=0;i<2;i++){var ph=(t*0.5+i*0.5)%1;cx.globalAlpha=floorA[b.floor]*(1-ph);cx.fillText("z",pos[0]+r*.8+ph*10*cam.s,pos[1]-r*2-ph*24*cam.s);}}
 if(b.st==="errors"){cx.fillStyle="#e45b5b";cx.fillText("×",pos[0],pos[1]-r*2.6);}
 if(b.replay&&!b.moving&&floorA[b.floor]>0.5)bubble(b,pos,r);
 cx.restore();b.sx=pos[0];b.sy=pos[1]-r;b.sr=r*1.3;}
// ---- floor drawing ----
function drawFloor(f,now){var z=fz(f),F=FLOORS[f],t=now/1000;cx.save();cx.globalAlpha=floorA[f];
 // dashed guides to floor below
 if(f>1){cx.setLineDash([5,6]);cx.strokeStyle="rgba(58,49,40,.45)";cx.lineWidth=1;[[0,0],[FW,0],[0,FD],[FW,FD]].forEach(function(c){var a=P(c[0],c[1],z-0.25),b=P(c[0],c[1],fz(f-1));cx.beginPath();cx.moveTo(a[0],a[1]);cx.lineTo(b[0],b[1]);cx.stroke();});cx.setLineDash([]);}
 box(0,0,z-0.25,FW,FD,0.25,F.slab||"#d8c8a8",F.floor);
 if(F.planks){
  var zt=z+0.003,rows=12,pw=FD/rows,pA="#5c3a28",pB="#523424",groove="#3f281c";
  for(var i=0;i<rows;i++){var y0=i*pw;poly([P(0,y0,zt),P(FW,y0,zt),P(FW,y0+pw,zt),P(0,y0+pw,zt)],i%2?pB:pA);}
  cx.save();cx.strokeStyle=groove;cx.lineWidth=Math.max(0.6,0.7*cam.s);cx.lineCap="butt";cx.globalAlpha=floorA[f]*0.4;
  for(var i=1;i<rows;i++){var a=P(0,i*pw,zt),b=P(FW,i*pw,zt);cx.beginPath();cx.moveTo(a[0],a[1]);cx.lineTo(b[0],b[1]);cx.stroke();}
  var bl=2.5;for(var i=0;i<rows;i++){for(var x=(i%2?bl/2:0)+bl;x<FW-0.1;x+=bl){var a=P(x,i*pw,zt),b=P(x,i*pw+pw,zt);cx.beginPath();cx.moveTo(a[0],a[1]);cx.lineTo(b[0],b[1]);cx.stroke();}}
  cx.restore();
 }
 // two walls
 poly([P(0,0,z),P(FW,0,z),P(FW,0,z+WALLH),P(0,0,z+WALLH)],F.wall);
 poly([P(0,0,z),P(0,FD,z),P(0,FD,z+WALLH),P(0,0,z+WALLH)],F.wall2);
 // windows on left wall + back wall
 [1.2,3.4].forEach(function(y){poly([P(0,y,z+0.9),P(0,y+1.4,z+0.9),P(0,y+1.4,z+2.0),P(0,y,z+2.0)],"#e8f2f6");var m1=P(0,y+0.7,z+0.9),m2=P(0,y+0.7,z+2.0);line(m1,m2);});
 poly([P(8.6,0,z+0.9),P(9.7,0,z+0.9),P(9.7,0,z+2.0),P(8.6,0,z+2.0)],"#e8f2f6");
 // wall screen with live bars (finance gets token screens)
 var fb=Object.keys(bots).map(function(k){return bots[k];}).filter(function(b){return b.floor===f;});
 if(f===3){tokScreen(0.9,z,"cloud",TOK.cloud,"/cloud");tokScreen(3.25,z,"local",TOK.local,"/");}else{
 var sl=function(k,a,b){return a+b*(0.5+0.5*Math.sin(t*0.25+k*1.7));};
 if(f===4)tokScreen(2,z,"",[0,1,2,3,4,5,6,7,8,9,10,11].map(function(k){return sl(k,0.35,0.6);}),null,Object.keys(bots).length+" bots on duty");
 else if(f===2)tokScreen(2,z,"",[0.91,0.84,0.77,sl(1,0.6,0.25)],null,"open roles",true);
 else tokScreen(2,z,"",[5,8,4,9,6,7,Math.round(sl(2,3,4))],null,"39 assets");}
 // whiteboard with stickies (framed art on exec floor)
 if(f===4){poly([P(5.8,0,z+1.0),P(7.6,0,z+1.0),P(7.6,0,z+1.9),P(5.8,0,z+1.9)],"#6b4a2e",1.5);poly([P(5.9,0,z+1.08),P(7.5,0,z+1.08),P(7.5,0,z+1.82),P(5.9,0,z+1.82)],"#e9d9b8");poly([P(6.1,0,z+1.15),P(6.9,0,z+1.15),P(6.7,0,z+1.6),P(6.4,0,z+1.45)],"#8aa3c2");}
 if(f!==4)poly([P(5.6,0,z+0.9),P(8.0,0,z+0.9),P(8.0,0,z+2.0),P(5.6,0,z+2.0)],"#fdfdfb");
 if(f!==4)[[5.9,1.6,"#ffe680"],[6.5,1.35,"#ffb3c7"],[7.1,1.65,"#b3e6ff"],[7.5,1.25,"#c9f0b0"],[6.2,1.1,"#ffd0a0"]].forEach(function(s){poly([P(s[0],0,z+s[1]),P(s[0]+0.3,0,z+s[1]),P(s[0]+0.3,0,z+s[1]+0.3),P(s[0],0,z+s[1]+0.3)],s[2],.6);});
 // signature prop
 var items=[];
 if(F.prop==="shelf")items.push([0.1,0.3,function(){box(0.05,0.3,z,0.45,1.6,2.0,"#c79a6b");for(var k=0;k<3;k++)box(0.5,0.4+k*0.5,z+0.5+k*0.5,0.02,0.35,0.35,["#e57373","#64b5f6","#81c784"][k]);}]);
 if(F.prop==="rack")items.push([0.1,0.3,function(){box(0.05,0.3,z,0.7,0.8,2.0,"#4a4f5c");for(var k=0;k<5;k++){var p=P(0.76,0.55,z+0.3+k*0.35);cx.fillStyle=(Math.sin(t*6+k)>0)?"#7CFC9A":"#2e7d32";cx.fillRect(p[0]-2,p[1]-2,4,4);}}]);
 if(F.prop==="safe")items.push([0.1,0.4,function(){box(0.1,0.4,z,0.9,0.9,0.9,"#8d939c");var p=P(1.0,0.85,z+0.45);cx.beginPath();cx.arc(p[0],p[1],5*cam.s,0,Math.PI*2);cx.fillStyle="#cfd3d8";cx.fill();cx.stroke();}]);
 if(F.prop==="board")items.push([0.2,0.2,function(){
  var z0=z+0.62,z1=z+2.06;
  function bp(u,v,inn){var o=inn||0,x=1.08*(1-u)+0.10*u+o,y=0.10*(1-u)+1.08*u+o;return P(x,y,z0+(z1-z0)*v);}
  poly([bp(-0.05,-0.08),bp(1.05,-0.08),bp(1.05,1.05),bp(-0.05,1.05)],"#6b4a2e");
  poly([bp(0.02,0.03,0.012),bp(0.98,0.03,0.012),bp(0.98,0.97,0.012),bp(0.02,0.97,0.012)],"#f6f3e8");
  var t0=0.10,t1=0.90,to=0.15;
  poly([bp(t0,-0.04,0.02),bp(t1,-0.04,0.02),bp(t1,-0.04,to),bp(t0,-0.04,to)],"#8a5a32");
  poly([bp(t0,-0.04,to),bp(t1,-0.04,to),bp(t1,-0.13,to),bp(t0,-0.13,to)],"#5c3a22");
  poly([bp(t0,-0.13,0.02),bp(t0,-0.04,0.02),bp(t0,-0.04,to),bp(t0,-0.13,to)],"#4a2e1a");
  [[0.28,"#2a4a6a"],[0.42,"#7a2e2e"],[0.56,"#2d5a3a"]].forEach(function(m){
   var u=m[0],o=0.07,x=1.08*(1-u)+0.10*u+o,y=0.10*(1-u)+1.08*u+o;
   box(x-0.03,y-0.03,z0+0.01,0.06,0.06,0.16,m[1]);
  });
  cx.save();cx.beginPath();
  [bp(0.05,0.08,0.02),bp(0.95,0.08,0.02),bp(0.95,0.94,0.02),bp(0.05,0.94,0.02)].forEach(function(q,i){i?cx.lineTo(q[0],q[1]):cx.moveTo(q[0],q[1]);});
  cx.closePath();cx.clip();
  function sketch(pts,col,w){cx.beginPath();pts.forEach(function(p,i){var q=bp(p[0],p[1],0.03);i?cx.lineTo(q[0],q[1]):cx.moveTo(q[0],q[1]);});cx.strokeStyle=col;cx.lineWidth=Math.max(0.8,w*Math.max(.6,cam.s));cx.lineCap="round";cx.lineJoin="round";cx.globalAlpha=0.42;cx.stroke();cx.globalAlpha=1;}
  var circ=[];for(var a=0;a<=18;a++){var th=a/18*Math.PI*2;circ.push([0.30+0.11*Math.cos(th),0.60+0.14*Math.sin(th)]); }sketch(circ,"#3d5c78",1.4);
  sketch([[0.54,0.54],[0.82,0.54],[0.82,0.84],[0.54,0.84],[0.54,0.54]],"#6a4338",1.2);
  sketch([[0.61,0.46],[0.88,0.46],[0.82,0.54],[0.54,0.54],[0.61,0.46]],"#6a4338",1.1);
  sketch([[0.14,0.28],[0.28,0.36],[0.42,0.24],[0.58,0.34],[0.74,0.22]],"#3f6a52",1.3);
  sketch([[0.20,0.84],[0.20,0.70]],"#5a4a6a",1.1);sketch([[0.13,0.77],[0.27,0.77]],"#5a4a6a",1.1);
  sketch([[0.14,0.71],[0.26,0.83]],"#5a4a6a",1.0);sketch([[0.14,0.83],[0.26,0.71]],"#5a4a6a",1.0);
  cx.restore();
 }]);
 // desks + laptops + stools
 if(f===4){[2.2,3.9].forEach(function(y,di){items.push([1.8,y,function(){[1.85,4.07].forEach(function(lx){box(lx,y-0.2,z,0.08,0.7,0.78,"#3b2617");});box(1.85,y-0.2,z,2.3,0.08,0.7,"#4a3020");box(1.8,y-0.25,z+0.78,2.4,0.8,0.1,"#5c3a22");
   var b=fb.filter(function(b){return b.idx===di;})[0],glow=b&&b.st==="working"&&!b.moving,bx=2.75;
   box(bx,y-0.05,z+0.88,0.5,0.35,0.03,"#c9ccd2");poly([P(bx,y-0.05,z+0.91),P(bx+0.5,y-0.05,z+0.91),P(bx+0.5,y-0.05,z+1.25),P(bx,y-0.05,z+1.25)],glow?"#bff5ff":"#2a2d33");box(3.6,y-0.1,z+0.88,0.25,0.25,0.12,"#c9a227");}]);
  items.push([1.81,y+0.55,function(){box(2.8,y+0.6,z,0.45,0.42,0.45,"#2b2b30");box(2.8,y+0.95,z+0.45,0.45,0.08,0.55,"#2b2b30");}]);});
 fb.filter(function(b){return b.idx>=2;}).forEach(function(ob,k){var sl=overflowSlot(4,k);
  items.push([sl.x-0.2,sl.y-0.4,function(){box(sl.x-0.38,sl.y-0.55,z,0.7,0.55,0.74,"#5c3a22");box(sl.x-0.42,sl.y-0.59,z+0.74,0.78,0.63,0.08,"#6a4430");
   var glow=ob.st==="working"&&!ob.moving,bx=sl.x-0.18,by=sl.y-0.4;
   box(bx,by,z+0.82,0.42,0.28,0.03,"#c9ccd2");poly([P(bx,by,z+0.85),P(bx+0.42,by,z+0.85),P(bx+0.42,by,z+1.18),P(bx,by,z+1.18)],glow?"#bff5ff":"#2a2d33");}]);
  items.push([sl.x,sl.y+0.15,function(){box(sl.x-0.12,sl.y+0.05,z,0.38,0.36,0.42,"#2b2b30");}]);});
} else [2.2,3.9].forEach(function(y,di){items.push([1.2,y,function(){[1.2,5.52].forEach(function(lx){box(lx,y-0.15,z,0.08,0.6,0.75,"#b08b5c");});box(1.2,y-0.15,z+0.75,4.4,0.6,0.08,"#e2c290");
  for(var k=0;k<3;k++){var bx=1.4+k*1.5,b=fb.filter(function(b){return b.idx===k+di*3;})[0],glow=b&&b.st==="working"&&!b.moving;
   box(bx,y-0.05,z+0.83,0.5,0.35,0.03,"#c9ccd2");poly([P(bx,y-0.05,z+0.86),P(bx+0.5,y-0.05,z+0.86),P(bx+0.5,y-0.05,z+1.2),P(bx,y-0.05,z+1.2)],glow?"#bff5ff":"#6f7684");}
 }]);for(var k=0;k<3;k++)(function(k){items.push([1.2+k*0.01,y+0.5,function(){box(1.475+k*1.5,y+0.57,z,0.35,0.35,0.45,"#ffffff");}]);})(k);/* one stool per laptop, viewer side, sorted between this desk and the next */});
 // lounge: sofa + armchair
 // rug (flat, drawn under everything) + lounge in front-left corner facing camera
 cx.lineWidth=1;var rug=function(rx,ry){var q=[];for(var a=0;a<40;a++){var t2=a/40*Math.PI*2;q.push(P(8.45+rx*Math.cos(t2),1.35+ry*Math.sin(t2),z+0.01));}return q;};poly(rug(1.15,1.15),"#f3d9e4");cx.setLineDash([4,3]);poly(rug(1.0,1.0),"#f3d9e4");cx.setLineDash([]);
 items.push([9.2,0.85,function(){box(7.4,0.02,z,1.8,0.2,0.9,"#c97878");box(7.4,0.22,z,1.8,0.6,0.45,"#d98c8c");}]);
 items.push([9.75,0.7,function(){box(9.3,0.25,z,0.45,0.45,0.5,"#b08b5c");box(9.26,0.21,z+0.5,0.53,0.53,0.05,"#e2c290");}]);
 items.push([9.95,2.0,function(){box(9.15,1.15,z,0.6,0.85,0.45,"#9cc7a4");box(9.75,1.15,z,0.2,0.85,0.85,"#88b590");}]);
 // plants
 [[9.4,5.4],[0.5,5.4]].forEach(function(p){items.push([p[0],p[1],function(){box(p[0]-0.2,p[1]-0.2,z,0.4,0.4,0.4,"#c4785a");var c=P(p[0],p[1],z+0.75);cx.beginPath();cx.arc(c[0],c[1],10*cam.s,0,Math.PI*2);cx.fillStyle="#7fbf8a";cx.fill();cx.stroke();}]);});
 // bots as items
 fb.forEach(function(b){items.push([b.x,b.y+0.01+(b.st==="resting"&&!b.moving?4:0),function(){drawBot(b,now);}]);});
 items.sort(function(a,b){return (a[0]+a[1])-(b[0]+b[1]);}).forEach(function(it){it[2]();});
 // pendant lamps removed per Michael
 cx.restore();}
var TOK={cloud:null,local:null,days:null},scrHits=[];
function pollTok(){fetch("/office2d/tokens.json",{cache:"no-store"}).then(function(r){return r.json();}).then(function(d){TOK=d;}).catch(function(){});}
pollTok();setInterval(pollTok,60000);
function fmtTok(v){return v>=1e9?(v/1e9).toFixed(1)+"B":v>=1e6?(v/1e6).toFixed(1)+"M":v>=1e3?Math.round(v/1e3)+"k":String(v);}
function tokScreen(x0,z,name,ser,href,lbl,horiz){var w=2.2,top=z+1.9,h=1.25;
 var q=[P(x0,0,top-h),P(x0+w,0,top-h),P(x0+w,0,top),P(x0,0,top)];poly(q,"#2f3238",1.2);if(href)scrHits.push([q,href]);
 var o=P(x0,0,top);cx.save();cx.transform(0.866*U*cam.s/100,0.5*U*cam.s/100,0,U*cam.s/100,o[0],o[1]);
 cx.lineCap="round";cx.strokeStyle="#9aa0a8";cx.lineWidth=7;cx.beginPath();cx.moveTo(14,16);cx.lineTo(80,16);cx.moveTo(14,30);cx.lineTo(56,30);cx.stroke();
 var ok=ser&&ser.length,today=ok?ser[ser.length-1]:null;
 cx.fillStyle="#fff";cx.font="700 20px 'Courier Prime','Courier New',monospace";cx.textBaseline="alphabetic";
 cx.fillText(lbl||(ok&&today!=null?fmtTok(today)+" "+name:"no data"),14,62);
 var by=h*100-12,band=by-74;/* bars stay below label band (baseline 62) */
 if(ok&&horiz){var rh=Math.floor((band-3*(ser.length-1))/ser.length);ser.forEach(function(v,i){cx.fillStyle=i===ser.length-1?"#f0a640":"#7fd48f";cx.fillRect(14,74+i*(rh+3),Math.max(6,v*(w*100-28)),rh);});}
 else if(ok){var mx=Math.max.apply(null,ser.map(function(v){return v||0;}))||1,n=ser.length,bw=n>7?12:14,gp=n>7?4:5,bx=w*100-12-n*(bw+gp)+gp;
  ser.forEach(function(v,i){if(v==null)return;var bh=Math.max(4,(v/mx)*band);cx.fillStyle=i===n-1?"#f0a640":"#7fd48f";cx.fillRect(bx+i*(bw+gp),by-bh,bw,bh);});}
 cx.restore();}
function line(a,b){cx.beginPath();cx.moveTo(a[0],a[1]);cx.lineTo(b[0],b[1]);cx.lineWidth=1;cx.strokeStyle="#3a3128";cx.stroke();}
// ---- tags ----
var tagMap={};
function tag(key,x,y,ax,ay,html,pin,onclick){var el=tagMap[key];if(!el){el=document.createElement("div");el.className="tag";tagsEl.appendChild(el);tagMap[key]=el;if(onclick)el.onclick=onclick;}
 el.style.setProperty("--pin",pin);if(el._h!==html){el.innerHTML=html;el._h=html;}el.style.left=x+"px";el.style.top=y+"px";el._seen=true;
 cx.beginPath();cx.moveTo(x,y);cx.lineTo(ax,ay);cx.lineWidth=.8;cx.strokeStyle="#3a3128";cx.stroke();cx.beginPath();cx.arc(ax,ay,2,0,Math.PI*2);cx.fillStyle="#3a3128";cx.fill();}
function drawTags(){Object.keys(tagMap).forEach(function(k){tagMap[k]._seen=false;});
 [4,3,2,1].forEach(function(f){if(floorA[f]<0.5||document.body.classList.contains("mobile"))return;var a=P(0,FD,fz(f)),F=FLOORS[f];
  tag("f"+f,a[0]-150,a[1]+6,a[0],a[1],"floor "+f+" · "+F.name+"<i>"+F.cap+"</i>","#e8a",function(){selectFloor(f);});
  // prop tags removed per Michael
 });
 var placed=[];Object.keys(bots).sort(function(a,c){return bots[c].sy-bots[a].sy;}).forEach(function(k){var b=bots[k];if(floorA[b.floor]<0.5||b.sx==null)return;var cap=(b.step||b.st).toLowerCase();if(cap.length>34)cap=cap.slice(0,33)+"…";
  var tx=b.sx+b.sr*0.9+10+45,ty=b.sy-b.sr-6,el0=tagMap["b"+k],tw=el0?el0.offsetWidth:90,th=el0?el0.offsetHeight:34;
  for(var g=0;g<12;g++){var L=tx-tw/2,T=ty-th,hit=placed.some(function(p){return L<p[0]+p[2]+4&&L+tw+4>p[0]&&T<p[1]+p[3]+3&&T+th+3>p[1];});if(!hit)break;ty-=th+4;}
  placed.push([tx-tw/2,ty-th,tw,th]);
  tag("b"+k,tx,ty,b.sx,b.sy-b.sr*0.6,esc(b.name)+(cam.s>0.8?"<i>"+esc(cap)+"</i>":""),ST[b.st],function(){focusOn(k);});});
 Object.keys(tagMap).forEach(function(k){tagMap[k].style.display=tagMap[k]._seen?"":"none";});}
// ---- camera / interaction ----
function overview(){var c=iso(FW/2,FD/2,FH*1.6);var fit=Math.min(W/(U*FW*1.9),H/(U*(FH*4+6)));cam.tx=c[0];cam.ty=c[1];cam.ts=Math.max(.35,fit);}
function selectFloor(f){focusFloor=f;focusBot=null;if(!f){overview();renderPanels();return;}
 var c=iso(FW/2,FD/2,(f-1)*FH+1);cam.tx=c[0];cam.ty=c[1];cam.ts=Math.min(W/(U*FW*1.3),H/(U*FD*1.4));renderPanels();}
function focusOn(name){var b=bots[name];if(!b)return;focusFloor=b.floor;focusBot=name;var c=iso(b.x,b.y,(b.floor-1)*FH+0.6);cam.tx=c[0];cam.ty=c[1];cam.ts=Math.min(3,Math.min(W,H)/(U*4));renderPanels();}
var drag=null,pts={};
cv.addEventListener("pointerdown",function(e){cv.setPointerCapture(e.pointerId);pts[e.pointerId]=[e.clientX,e.clientY];drag={x:e.clientX,y:e.clientY,moved:0};stopTour();});
cv.addEventListener("pointermove",function(e){if(!pts[e.pointerId])return;var ids=Object.keys(pts);
 if(ids.length===2){var o=pts[ids[0]],p=pts[ids[1]],d0=Math.hypot(o[0]-p[0],o[1]-p[1]);pts[e.pointerId]=[e.clientX,e.clientY];o=pts[ids[0]];p=pts[ids[1]];var d1=Math.hypot(o[0]-p[0],o[1]-p[1]);if(d0>0){cam.ts=cam.s=Math.max(.3,Math.min(4,cam.s*d1/d0));}return;}
 pts[e.pointerId]=[e.clientX,e.clientY];if(!drag)return;var dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.moved+=Math.abs(dx)+Math.abs(dy);drag.x=e.clientX;drag.y=e.clientY;
 cam.x-=dx/cam.s;cam.y-=dy/cam.s;cam.tx=cam.x;cam.ty=cam.y;focusBot=null;});
function up(e){delete pts[e.pointerId];if(drag&&drag.moved<6)clickAt(e.clientX,e.clientY);drag=null;}
cv.addEventListener("pointerup",up);cv.addEventListener("pointercancel",function(e){delete pts[e.pointerId];drag=null;});
cv.addEventListener("wheel",function(e){e.preventDefault();stopTour();var k=Math.exp(-e.deltaY*0.0015);var wx=(e.clientX-W/2)/cam.s+cam.x,wy=(e.clientY-H/2)/cam.s+cam.y;
 cam.s=cam.ts=Math.max(.3,Math.min(4,cam.s*k));cam.x=cam.tx=wx-(e.clientX-W/2)/cam.s;cam.y=cam.ty=wy-(e.clientY-H/2)/cam.s;},{passive:false});
function clickAt(x,y){var hit=null;Object.keys(bots).forEach(function(k){var b=bots[k];if(floorA[b.floor]<.5||b.sx==null)return;if(Math.hypot(x-b.sx,y-b.sy)<b.sr)hit=k;});
 if(hit){focusOn(hit);return;}
 for(var si=0;si<scrHits.length;si++)if(inPoly(x,y,scrHits[si][0])){window.open(scrHits[si][1],"_blank","noopener");return;}
 for(var f=4;f>=1;f--){if(floorA[f]<.5)continue;var q=[P(0,0,fz(f)),P(FW,0,fz(f)),P(FW,FD,fz(f)),P(0,FD,fz(f))];if(inPoly(x,y,q)||inPoly(x,y,[P(0,0,fz(f)),P(FW,0,fz(f)),P(FW,0,fz(f)+WALLH),P(0,0,fz(f)+WALLH)])){selectFloor(f);return;}}}
function inPoly(x,y,q){var c=false;for(var i=0,j=q.length-1;i<q.length;j=i++){if(((q[i][1]>y)!==(q[j][1]>y))&&(x<(q[j][0]-q[i][0])*(y-q[i][1])/(q[j][1]-q[i][1])+q[i][0]))c=!c;}return c;}
window.addEventListener("keydown",function(e){if(e.target.tagName==="INPUT")return;if(/^[0-4]$/.test(e.key)){stopTour();selectFloor(+e.key);}if(e.key==="Escape")selectFloor(0);});
// tour
var tourBtn=document.getElementById("tourBtn");
function stopTour(){if(tour){clearInterval(tour);tour=null;tourBtn.textContent="tour";}}
tourBtn.onclick=function(){if(tour){stopTour();return;}var seq=[];[4,3,2,1].forEach(function(f){seq.push(["f",f]);Object.keys(bots).filter(function(k){return bots[k].floor===f;}).forEach(function(k){seq.push(["b",k]);});});seq.push(["f",0]);
 var i=0;function step(){var s=seq[i++%seq.length];s[0]==="f"?selectFloor(s[1]):focusOn(s[1]);}step();tour=setInterval(step,3200);tourBtn.textContent="stop tour";};
// ---- mobile/desktop toggle (saved per device) ----
var modeBtn=document.getElementById("modeBtn"),infoBtn=document.getElementById("infoBtn");
function movePanels(mob){var L=document.getElementById("left"),R=document.getElementById("right");
 if(mob){[].slice.call(R.children).forEach(function(c){c.dataset.home="right";L.insertBefore(c,L.firstChild&&L.firstChild.nextSibling);});}
 else{[].slice.call(L.querySelectorAll("[data-home=right]")).forEach(function(c){R.appendChild(c);});}}
function setMode(m){var mob=m==="mobile";movePanels(mob);document.body.classList.toggle("mobile",mob);if(!mob)document.body.classList.remove("panels-open");
 modeBtn.textContent=mob?"desktop":"mobile";modeBtn.title="switch to "+(mob?"desktop":"mobile")+" layout";try{localStorage.setItem("o2mode",m);}catch(_){}
 resize();focusFloor?selectFloor(focusFloor):overview();}
modeBtn.onclick=function(){setMode(document.body.classList.contains("mobile")?"desktop":"mobile");};
infoBtn.onclick=function(){document.body.classList.toggle("panels-open");infoBtn.textContent=document.body.classList.contains("panels-open")?"close":"info";};
(function(){var m=null;try{m=localStorage.getItem("o2mode");}catch(_){}setMode(m||(innerWidth<760?"mobile":"desktop"));})();
document.getElementById("cleanBtn").onclick=function(){document.body.classList.toggle("clean");};
// ---- panels ----
var hintEl=document.getElementById("hint");
function hint(msg){hintEl.innerHTML=msg+' <button class="btn" onclick="this.parentNode.style.display=\'none\'">ok</button>';hintEl.style.display="block";}
window.__o2hint=hint;
function counts(){var c={working:0,waiting:0,errors:0,resting:0};Object.keys(bots).forEach(function(k){c[bots[k].st]++;});return c;}
function mins(b){return b.since?Math.max(0,Math.round((Date.now()/1000-b.since)/60)):0;}
function stats(b){var steps=b.events.length,tasks=b.events.filter(function(e){return e.status==="done";}).length,work=0,ev=b.events.slice().sort(function(a,c){return a.ts-c.ts;});
 for(var i=0;i<ev.length;i++)if(ev[i].status==="working"){var nx=ev[i+1]?ev[i+1].ts:Date.now()/1000;work+=Math.min(nx-ev[i].ts,4*3600);}return {steps:steps,tasks:tasks,hours:(work/3600).toFixed(1)};}
function renderPanels(){var c=counts();document.getElementById("pill").textContent=c.working+" working · "+c.waiting+" waiting · "+c.errors+" errors · "+c.resting+" resting";
 var fh="";[4,3,2,1].forEach(function(f){var dots=Object.keys(bots).filter(function(k){return bots[k].floor===f;}).map(function(k){return '<span class="dot" title="'+esc(k)+'" style="background:'+ST[bots[k].st]+'"></span>';}).join("");
  fh+='<div class="row" data-f="'+f+'" style="'+(focusFloor===f?"font-weight:800":"")+'">'+f+' · '+FLOORS[f].name+' <span style="margin-left:auto;display:flex;gap:3px">'+dots+'</span></div>';});
 fh+='<div class="row" data-f="0" style="'+(focusFloor===0?"font-weight:800":"")+'">0 · overview</div>';
 var fe=document.getElementById("floors");fe.innerHTML=fh;fe.querySelectorAll(".row").forEach(function(r){r.onclick=function(){stopTour();selectFloor(+r.dataset.f);};});
 var w=Object.keys(bots).filter(function(k){return bots[k].st==="waiting";});
 document.getElementById("waiting").innerHTML=w.length?w.map(function(k){var b=bots[k];return '<div style="margin-bottom:8px"><b>'+esc(k)+'</b> <span class="muted">'+mins(b)+'m</span><div style="font-size:12px;margin:3px 0 5px">'+esc(b.step)+'</div>'+
  '<button class="btn" data-h="a">Approve</button> <button class="btn" data-h="s">Skip</button> <button class="btn" data-h="c">Chat</button></div>';}).join(""):'<div class="muted">nothing yet</div>';
 document.querySelectorAll("#waiting .btn").forEach(function(btn){btn.onclick=function(){hint(btn.dataset.h==="c"?"open this bot's chat in the Grok Bot app to reply.":"this board is read-only. approve or skip in the bot's chat in the Grok Bot app.");};});
 var fin=log.filter(function(e){return e.status==="done";}).slice(-8).reverse();
 document.getElementById("finished").innerHTML=fin.length?fin.map(function(e){return '<div class="row" style="cursor:default"><span class="dot" style="background:'+ST.resting+'"></span><span><b>'+esc(e.bot)+'</b> '+esc(e.step)+' <span class="muted">'+fmtT(e.ts)+'</span></span></div>';}).join(""):'<div class="muted">nothing yet</div>';
 var lg=log.slice().sort(function(a,c){return a.ts-c.ts;}).slice(-30).reverse();document.getElementById("log").innerHTML=lg.length?lg.map(function(e){return '<div class="row"><time>'+fmtT(e.ts)+'</time><span class="dot" style="margin-top:4px;background:'+ST[mapStatus(e.status)]+'"></span><span><b>'+esc(e.bot)+'</b> '+esc(e.step)+'</span></div>';}).join(""):'<div class="muted">nothing yet</div>';
 var bc=document.getElementById("botcard");if(!focusBot||!bots[focusBot]){bc.innerHTML='<h3>bot</h3><div class="muted">click a bot</div>';return;}
 var b=bots[focusBot],s=stats(b),rec=b.events.slice(-5).reverse();
 bc.innerHTML='<h3>'+esc(b.name)+'</h3><div class="row" style="cursor:default"><span class="dot" style="background:'+ST[b.st]+'"></span>'+b.st+' · '+mins(b)+' min</div>'+
  '<div style="font-size:13px">floor '+b.floor+' · '+FLOORS[b.floor].name+' · '+(b.idx>=(SEAT_COUNT[b.floor]||6)?'side desk':'desk '+(b.idx+1))+'</div>'+
  '<div style="font-size:13px;margin:6px 0"><b>now:</b> '+(esc(b.step)||'<span class="muted">nothing yet</span>')+'</div>'+
  '<div style="font-size:12px">'+s.steps+' steps · '+s.tasks+' tasks · '+s.hours+' h worked</div>'+
  '<h3 style="margin-top:8px">recent steps</h3>'+(rec.length?rec.map(function(e){return '<div class="row" style="cursor:default;font-size:12px"><time class="muted">'+fmtT(e.ts)+'</time> '+esc(e.step)+'</div>';}).join(""):'<div class="muted">nothing yet</div>')+
  '<div style="margin-top:8px"><button class="btn" id="chatBtn">chat</button></div>';
 document.getElementById("chatBtn").onclick=function(){hint("open "+esc(b.name)+"'s chat in the Grok Bot app.");};}
// ---- data ----
var dirty=true;
fetch("/office3d/tools/shapes.json").then(function(r){return r.json();}).then(function(d){Object.keys(d.bots||{}).forEach(function(id){var x=d.bots[id];SHAPES[id]=[x.shape,x.color];
 Object.keys(bots).forEach(function(k){if(bots[k].id===id){bots[k].shape=x.shape;bots[k].color=x.color;}});});}).catch(function(){});
function startFeeds(){
fetch("/office/json").then(function(r){return r.json();}).then(function(d){Object.keys(d.bots||{}).forEach(function(k){onEvent(d.bots[k]);});renderPanels();}).catch(function(){});
try{var es=new EventSource("/office/events");es.addEventListener("status",function(m){try{onEvent(JSON.parse(m.data));renderPanels();dirty=false;}catch(_){}});}catch(_){}}
fetch("/office2d/roster.json",{cache:"no-store"}).then(function(r){return r.json();}).then(function(d){
 var rs=(d.bots||[]).map(function(b){return [b.name,b.floor,b.id];});if(!rs.length)throw 0;ROSTER=rs;
}).catch(function(){}).then(function(){ROSTER.forEach(function(r){ensureBot(r[0]);});assignSeats();dirty=true;startFeeds();});
pollRecent();setInterval(pollRecent,120000);setInterval(lifeTick,4000);
setInterval(function(){if(dirty){dirty=false;renderPanels();}},1000);setInterval(renderPanels,30000);
// ---- loop ----
function resize(){DPR=Math.min(window.devicePixelRatio||1,2);W=innerWidth;H=innerHeight;cv.width=W*DPR;cv.height=H*DPR;}
window.addEventListener("resize",function(){resize();focusFloor?selectFloor(focusFloor):overview();});
resize();overview();(function(){var h=decodeURIComponent(location.hash.slice(1));if(/^f[1-4]$/.test(h)){selectFloor(+h[1]);[1,2,3,4].forEach(function(f){floorOff[f]=f===focusFloor?0:(f>focusFloor?9:-9);floorA[f]=f===focusFloor?1:0;});}else if(h.indexOf("bot=")===0)focusOn(h.slice(4));})();cam.x=cam.tx;cam.y=cam.ty;cam.s=cam.ts;
var last=performance.now(),dtS=0.016;
function frame(now){scrHits=[];dtS=Math.min(0.05,(now-last)/1000);last=now;var k=1-Math.pow(0.002,dtS);
 stepBots();
 if(focusBot&&bots[focusBot]){var b=bots[focusBot],c=iso(b.x,b.y,(b.floor-1)*FH+0.6);cam.tx=c[0];cam.ty=c[1];}
 cam.x+=(cam.tx-cam.x)*k;cam.y+=(cam.ty-cam.y)*k;cam.s+=(cam.ts-cam.s)*k;
 [1,2,3,4].forEach(function(f){var to=focusFloor&&f!==focusFloor?(f>focusFloor?9:-9):0,ta=focusFloor&&f!==focusFloor?0:1;floorOff[f]+=(to-floorOff[f])*k;floorA[f]+=(ta-floorA[f])*k;});
 cx.setTransform(DPR,0,0,DPR,0,0);cx.fillStyle="#f3ead8";cx.fillRect(0,0,W,H);
 if(!grainPat)grainPat=cx.createPattern(grain,"repeat");cx.fillStyle=grainPat;cx.fillRect(0,0,W,H);
 [1,2,3,4].forEach(function(f){if(floorA[f]>0.02)drawFloor(f,now);});
 drawTags();requestAnimationFrame(frame);}
requestAnimationFrame(frame);
})();
