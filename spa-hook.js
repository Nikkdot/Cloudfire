(() => {
  if (window.__cfSpaHookInstalled) return;
  window.__cfSpaHookInstalled = true;

  const notify = () => {
    try {
      window.dispatchEvent(new CustomEvent('__cloudfire_nav__'));
    } catch {}
  };

  const notifyPending = (url) => {
    try {
      window.dispatchEvent(new CustomEvent('__cloudfire_nav_pending__', { detail: String(url || '') }));
    } catch {}
  };

  try {
    const origPush = History.prototype.pushState;
    const origReplace = History.prototype.replaceState;

    History.prototype.pushState = function (...args) {
      if (args[2]) notifyPending(new URL(String(args[2]), location.href).href);
      const res = origPush.apply(this, args);
      notify();
      return res;
    };

    History.prototype.replaceState = function (...args) {
      if (args[2]) notifyPending(new URL(String(args[2]), location.href).href);
      const res = origReplace.apply(this, args);
      notify();
      return res;
    };
  } catch {}

  try {
    if (window.navigation && typeof window.navigation.addEventListener === 'function') {
      window.navigation.addEventListener('navigate', (evt) => {
        if (evt?.destination?.url) notifyPending(evt.destination.url);
      });
      window.navigation.addEventListener('currententrychange', notify);
      window.navigation.addEventListener('navigatesuccess', notify);
    }
  } catch {}

  window.addEventListener('hashchange', notify, true);
  window.addEventListener('popstate', notify, true);
  const handlePointerNav = (e) => {
    const anchor = e.target && typeof e.target.closest === 'function' ? e.target.closest('a[href]') : null;
    if (anchor && anchor.href) {
      notifyPending(anchor.href);
    }
  };
  document.addEventListener('pointerdown', handlePointerNav, true);
  document.addEventListener('click', (e) => {
    handlePointerNav(e);
    queueMicrotask(notify);
    requestAnimationFrame(notify);
  }, true);

  const GUARDED_EVENTS = new Set(['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'focusin']);
  const wrappedListeners = new WeakMap();
  const origAdd = EventTarget.prototype.addEventListener;
  const origRemove = EventTarget.prototype.removeEventListener;

  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (
      (this === window || this === document) &&
      typeof listener === 'function' &&
      GUARDED_EVENTS.has(type)
    ) {
      let wrapped = wrappedListeners.get(listener);
      if (!wrapped) {
        wrapped = function (evt) {
          if (document.getElementById('cloudfire-lock-shield-host')) {
            return;
          }
          return listener.call(this, evt);
        };
        wrappedListeners.set(listener, wrapped);
      }
      return origAdd.call(this, type, wrapped, options);
    }
    return origAdd.call(this, type, listener, options);
  };

  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    if (typeof listener === 'function' && wrappedListeners.has(listener)) {
      return origRemove.call(this, type, wrappedListeners.get(listener), options);
    }
    return origRemove.call(this, type, listener, options);
  };
})();
