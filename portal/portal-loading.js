(() => {
  if (location.hash === "#app") return;
  const layer = document.querySelector(".portal-loading");
  let showTimer, hideTimer;
  const reset = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    layer.hidden = true;
  };
  window.addEventListener("pageshow", reset);
  window.addEventListener("pagehide", reset);
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (!event.target.closest(".service-panel")) return;
    reset();
    // Allow native navigation and show feedback only when the browser is still waiting.
    showTimer = setTimeout(() => { layer.hidden = false; }, 150);
    hideTimer = setTimeout(reset, 5000);
  });
})();
