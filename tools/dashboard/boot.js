// Runs before the first paint (a classic script in <head>): which page this is, the tab the owner last chose and whether this
// browser was last signed out, so the shell starts where the app was instead of jumping once the data arrives.
(() => {
  const root = document.documentElement;
  root.dataset.page = /^\/projects\/?$/.test(location.pathname) ? 'projects' : 'home';
  try {root.dataset.tab = sessionStorage.getItem('hf-main-tab') || '';} catch {/* Storage may be disabled. */}
  try {if (localStorage.getItem('hf-signed-out')==='1') root.dataset.signedout = 'last';} catch {/* Storage may be disabled. */}
  root.classList.add('booting');
})();
