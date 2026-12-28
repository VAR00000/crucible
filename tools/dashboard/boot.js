// There are two layouts, the phone's and the desktop's, and the width alone chooses (1024 px in the style sheets). A phone on its side gets the
// desktop's: it lays the page out that wide and shows it smaller, so no page needs rules of its own for a turned phone.
const DESKTOP = 1024;
const viewport = document.querySelector('meta[name=viewport]'), upright = viewport.content, turned = matchMedia('(orientation: landscape)');
function fitScreen() {
  // The phone's own word where it has one: a keyboard can make an upright page wider than high.
  const side = screen.orientation?.type ? screen.orientation.type.startsWith('landscape') : turned.matches;
  const content = side && Math.max(screen.width,screen.height)<DESKTOP ? 'width='+DESKTOP : upright;
  if (viewport.content!==content) viewport.content = content;
}
fitScreen();
turned.addEventListener('change',fitScreen);
screen.orientation?.addEventListener?.('change',fitScreen);
// Going back also brings back how large the page stood then. For a page left upright that is too large on a phone since turned, which would show
// only a part of it, so the page is held at its whole width for that moment.
addEventListener('popstate',()=>{
  if (viewport.content===upright) return;
  const {width,scale} = visualViewport;
  viewport.content = 'width='+DESKTOP+', maximum-scale='+width*scale/DESKTOP;
  requestAnimationFrame(()=>requestAnimationFrame(fitScreen));
});

// The loading screen covers the page from the first paint until its data is there.
document.documentElement.classList.add('booting');
