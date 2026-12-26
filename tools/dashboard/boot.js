// Set the loading state before the first paint. The opening belongs to a cold start: a reload, a page opened from the dashboard and a tab
// that the system brings back load quietly.
document.documentElement.classList.add('booting');
try {
  if (!sessionStorage.getItem('crucible-opened')) document.documentElement.classList.add('show-opening');
  sessionStorage.setItem('crucible-opened','1');
} catch {document.documentElement.classList.add('show-opening');}
