/**
 * The opening (#1234): lights run down along the threads, into the crucible and out of it again, while a cold start loads. It is the approved
 * motion as it was drawn, seed included, so change a number here only together with that design. It shows no progress. It ends when the page is
 * ready, on a tap or on Escape, whichever comes first, and nothing waits for it.
 */
const root = document.documentElement, cover = document.getElementById('opening');
const FADE = 950, INTERVAL = 30; // ms: the fade in dashboard.css and a little more; the least time between two pictures
let release;

/** Fades the opening out and lets go of everything it holds. Safe to call at any time. */
export function closeOpening() {release?.();}

function shine(pen, x, y, r, colour, power) {
  const light = pen.createRadialGradient(x,y,0,x,y,r);
  light.addColorStop(0,colour);light.addColorStop(.24,colour+'80');light.addColorStop(1,colour+'00');
  pen.globalAlpha = power;pen.fillStyle = light;pen.fillRect(x-r,y-r,2*r,2*r);pen.globalAlpha = 1;
}
/** The glowing crucible with its stream, `r` px from its middle to its rim's end. `icons/splash.ts` draws the mark in the header with it too. */
export function crucible(pen, x, y, r, time, blur) {
  pen.save();pen.translate(x,y);pen.scale(r/32,r/32);
  shine(pen,0,0,114,'#ff7013',.42+.045*Math.sin(time*1.7));shine(pen,0,0,54,'#ff780d',.66);
  pen.globalCompositeOperation = 'source-over';
  pen.beginPath();pen.moveTo(-31,0);pen.bezierCurveTo(-28,8,-4,5,-2,28);pen.quadraticCurveTo(0,37,2,28);pen.bezierCurveTo(4,5,28,8,31,0);
  const fire = pen.createLinearGradient(0,0,0,32);
  fire.addColorStop(0,'#ffec99');fire.addColorStop(.34,'#ff9c12');fire.addColorStop(1,'#ff651700');pen.fillStyle = fire;pen.fill();
  pen.beginPath();pen.ellipse(0,0,31,8,0,0,Math.PI*2);pen.fillStyle = '#be4308';pen.fill();
  pen.strokeStyle = '#fff7c5';pen.shadowColor = '#ff7800';pen.shadowBlur = 10*blur;pen.lineWidth = 3;pen.stroke();pen.stroke();
  pen.restore();
}

/** Draws the loom at a time (s) on two canvases: the threads, and the same picture small, which the style sheet blurs into a bloom. */
function loom(silk, bloom) {
  const c = silk.getContext('2d'), b = bloom.getContext('2d');
  let seed = 8313, W, H, X, Y, L, A, R, ratio, portrait;
  const rand = () => (seed = Math.imul(1664525,seed)+1013904223>>>0)/4294967296;
  const palette = ['#ffae59','#af84fc','#63ebce','#82c9ff','#e8a383','#91a5ff'];
  // Where each bundle ends beside the crucible and above or below it, as parts of the picture, and its colour.
  const fans = [[-.94,.82,1],[-.65,.6,4],[-.28,.72,0],[.08,.86,0],[.37,.62,3],[.83,.94,2],[.69,.38,1],[-.83,.44,2]];
  const fibers = [];
  for (const side of [-1,1]) for (let g = 0; g<8; g++) for (let k = 0; k<(side<0?5:8); k++) {
    const [y,x,colour] = fans[g];
    fibers.push({side,g,k,y:y+(rand()-.5)*.12,x:side<0 ? x+(k?rand()*.34:0) : 1.13+rand()*.2,col:palette[colour],phase:rand()*6.28,
      rate:.24+rand()*.36,alpha:.14+rand()*.41,weight:.45+rand()*.85,travel:rand(),speed:.045+rand()*.065});
  }
  const point = (x, y) => [X+y*A,Y+x*L];
  const glow = (...light) => shine(c,...light);
  const along = (p, t) => {const u = 1-t;return [0,1].map(k=>u*u*u*p[0][k]+3*u*u*t*p[1][k]+3*u*t*t*p[2][k]+t*t*t*p[3][k]);};
  function thread(points, stops, {weight}, strength, soft) {
    const [p0,p1,p2,p3,p4,p5,end] = points;
    c.beginPath();c.moveTo(...p0);c.bezierCurveTo(...p1,...p2,...p3);c.bezierCurveTo(...p4,...p5,...end);
    c.strokeStyle = stops;c.lineWidth = weight;c.globalAlpha = strength;c.stroke();
    if (soft) {[c.globalAlpha,c.lineWidth] = soft;c.stroke();}
    c.globalAlpha = 1;
  }
  const on = ([p0,p1,p2,p3,p4,p5,end], v) => v<.5 ? along([p0,p1,p2,p3],v*2) : along([p3,p4,p5,end],v*2-1);
  /** A thread on an upright screen. */
  function tall(f, t) {
    const {side:s,g,k,x,y,col,phase,rate,alpha} = f;
    const twist = Math.sin(t*rate+phase), wave = Math.sin(t*.34+g*.91), a = t*.32+g*1.93;
    const end = point(s*x,y+.046*Math.sin(a)+.018*twist), p1 = point(s*.18,.045*twist+.045*wave);
    const p2 = point(s*x*.45,s<0 ? y*.45+.28*Math.sin(a)+.11*twist : Math.cos(a)*1.11+.2*twist);
    const p3 = point(s*x*.68,s<0 ? y*.77+.15*Math.sin(a)+.075*twist : .53*Math.cos(a)+.19*y+.16*twist);
    const points = [[X,Y],p1,p2,p3,[2*p3[0]-p2[0],2*p3[1]-p2[1]],point(s*x*.91,y+.2*Math.sin(a+1)+.09*twist),end];
    const ink = c.createLinearGradient(X,Y,...end);
    ink.addColorStop(0,'#ff982d');ink.addColorStop(.17,'#ffb67e');ink.addColorStop(.42,col);ink.addColorStop(.74,col+'ba');ink.addColorStop(1,s<0&&k ? '#00000000' : col+'99');
    thread(points,ink,f,alpha*(.81+.18*twist),k<3&&[.042,4.3]);
    if (!k&&s<0) {glow(...end,18,col,.45);glow(...end,6,col,.92);glow(...end,3,'#fffbee',.95);}
    if (k===1||k===4) {
      const way = (f.travel+t*f.speed)%1, v = s<0 ? 1-way : way, light = Math.sin(Math.PI*v)**2*(k===1?.9:.48), at = on(points,v);
      glow(...at,10,col,light*.37);glow(...at,4,col,light);glow(...at,2.1,'#fff8db',light);
    }
  }
  /** A thread on a wide screen. */
  function wide(f, t) {
    const {side:s,g,k,x,y,col,phase,rate,alpha} = f, upper = s<0;
    const sway = Math.sin(.35*t+1.95*g), twirl = Math.sin(rate*t+phase), drift = Math.cos(.29*t+g*1.95);
    const axis = s*(upper ? Math.min(.88,x*.91) : x), spread = (upper?.91:.86)*y, end = point(axis,spread+.052*sway+.026*twirl);
    const base = [X+(upper?.29:.034)*R*twirl,Y+(upper?0:R*.39)], neck = point(axis*.24,.035*sway+.012*twirl);
    const mid = point(axis*.54,.51*spread+.19*drift+.055*twirl), p2 = point(axis*.38,.29*spread+.28*drift+.05*twirl);
    const points = [base,neck,p2,mid,[2*mid[0]-p2[0],2*mid[1]-p2[1]],point(axis*.86,spread+.19*sway+.05*twirl),end];
    const ink = c.createLinearGradient(X,Y,X,end[1]);
    ink.addColorStop(0,'#ff9d2a');ink.addColorStop(.12,'#ffb36b');ink.addColorStop(.35,col);ink.addColorStop(.78,col+'ce');ink.addColorStop(1,upper&&k ? '#00000000' : col+'a1');
    thread(points,ink,f,alpha*(.9+.14*twirl),k<3&&[.043,4.5]);
    if (!k&&upper) {glow(...end,21,col,.45);glow(...end,8,col,.89);glow(...end,3.6,'#fffbee',.96);}
    if (k===1||k===3||k===5) {
      const way = (f.travel+t*(.105+f.speed))%1, v = upper ? 1-way : way, light = Math.sin(Math.PI*v)**1.5*(k===1?.97:.59), at = on(points,v);
      glow(...at,14,col,light*.37);glow(...at,5,col,light);glow(...at,2.2,'#fffbee',light);
    }
  }
  return {
    fit() {
      W = innerWidth;H = innerHeight;portrait = W<=H;X = W/2;Y = H*.46;L = H*.5;
      A = portrait ? Math.min(W*.42,H*.24) : Math.min(H*.64,W*.44);R = Math.max(18,Math.min(40,Math.min(W,H)*.041));ratio = Math.min(devicePixelRatio,2);
      for (const [pen,scale] of [[c,ratio],[b,.5]]) {
        pen.canvas.width = W*scale;pen.canvas.height = H*scale;
        pen.setTransform(scale,0,0,scale,0,0);pen.globalCompositeOperation = 'lighter';
      }
    },
    paint(t) {
      c.clearRect(0,0,W,H);b.clearRect(0,0,W,H);
      for (const fiber of fibers) (portrait?tall:wide)(fiber,t);
      b.drawImage(silk,0,0,W,H);
      crucible(c,X,Y,R,t,ratio);
    },
  };
}

/** Takes the opening away at once. */
function drop() {root.classList.remove('show-opening');cover.remove();}

function open() {
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), ended = new AbortController(), started = performance.now();
  const canvases = [cover.querySelector('.opening-silk'),cover.querySelector('.opening-bloom')], picture = loom(...canvases);
  let frameId = 0, painted = -Infinity;
  const paint = now => {picture.paint(calm.matches ? 0 : Math.max(0,now-started)/1000);painted = now;};
  const frame = now => {
    if (now-painted>INTERVAL) paint(now);
    frameId = calm.matches ? 0 : requestAnimationFrame(frame);
  };
  const turn = () => {picture.fit();paint(performance.now());};
  release = () => {
    release = undefined;
    ended.abort();root.classList.remove('show-opening');
    setTimeout(()=>{
      cancelAnimationFrame(frameId);cover.remove();
      for (const canvas of canvases) canvas.width = canvas.height = 0; // phones hold on to the memory of a canvas for long
    },calm.matches?0:FADE);
  };
  addEventListener('resize',turn,{signal:ended.signal});
  calm.addEventListener('change',()=>{cancelAnimationFrame(frameId);frame(performance.now()+INTERVAL);},{signal:ended.signal});
  cover.addEventListener('click',closeOpening,{signal:ended.signal});
  // First in line, so that Escape closes the opening and nothing below it.
  addEventListener('keydown',event=>{if (event.key==='Escape') {event.stopImmediatePropagation();closeOpening();}},{capture:true,signal:ended.signal});
  turn();
  frameId = calm.matches ? 0 : requestAnimationFrame(frame);
}

if (!root.classList.contains('show-opening')) drop();
// A picture that can't be drawn, as on a phone that is out of canvas memory, must not keep the dashboard from loading.
else try {open();} catch (error) {release = undefined;drop();console.warn('The opening could not be drawn.',error);}
