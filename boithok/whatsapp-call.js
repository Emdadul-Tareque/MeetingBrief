// Runs in the authorized call tab via chrome.scripting.executeScript.
export function readWhatsAppCallName() {
  if (location.origin !== "https://web.whatsapp.com") return "";

  const panelSelector = '[data-testid="call-panel"], [data-testid="call-window"], [data-testid="call-screen"], [data-testid="call-overlay"], [data-testid="voice-call"], [data-testid="video-call"]';
  const hangupSelector = [
    '[data-testid*="end-call" i]', '[data-testid*="call-end" i]', '[data-testid*="hangup" i]',
    '[data-icon*="end-call" i]', '[data-icon*="call-end" i]', '[data-icon*="hangup" i]',
    'button[aria-label]', '[role="button"][aria-label]', 'button[title]',
  ].join(", ");
  const nameSelectors = [
    '[data-testid="call-participant-name"], [data-testid="call-contact-name"], [data-testid="call-peer-name"], [data-testid="call-callee-name"], [data-testid="call-name"], [data-testid="call-title"]',
    '[data-testid="call-header"] [title], [data-testid="call-header"] h1, [data-testid="call-header"] h2, [data-testid="call-header"] [role="heading"]',
    'h1, h2, [role="heading"]',
  ];
  const chatArea = '#main, #pane-side, [data-testid="conversation-panel-wrapper"], [aria-label="Chat list"]';
  const generic = /^(?:whatsapp(?: web)?|you|me|unknown(?: caller)?|incoming call|outgoing call|(?:whatsapp |group )?(?:voice |video )?call|call with whatsapp|calling|ringing|connecting|reconnecting|call ended|কল|ভয়েস কল|ভিডিও কল|কল হচ্ছে|সংযোগ হচ্ছে|আপনি|আমি)[.\s…]*$/iu;

  function visible(node) {
    return node.getClientRects().length > 0
      && getComputedStyle(node).visibility === "visible"
      && !node.closest('[hidden], [aria-hidden="true"]');
  }

  function nameFrom(node) {
    if (!visible(node) || node.closest('button, [role="button"], [role="menu"]')) return "";
    const value = (node.getAttribute("title") || node.textContent).replace(/\s+/gu, " ").trim();
    if (!/\p{L}/u.test(value) || value.length > 120 || generic.test(value)) return "";
    return value;
  }

  function isHangup(node) {
    const id = (node.getAttribute("data-icon") || node.getAttribute("data-testid") || "").toLowerCase();
    const label = (node.getAttribute("aria-label") || node.getAttribute("title") || "").trim();
    return visible(node)
      && (/end-call|call-end|hangup/.test(id) || /^(?:end(?: the)? (?:voice |video )?call|hang[ -]?up|কল (?:শেষ|বন্ধ) করুন|कॉल समाप्त करें)$/iu.test(label));
  }

  const names = new Set();
  for (const control of document.querySelectorAll(hangupSelector)) {
    if (!isHangup(control)) continue;

    // Never read the selected chat or the conversation list as evidence of who's on the call.
    const panel = control.closest(panelSelector) || control.closest('[role="dialog"], dialog, [aria-modal="true"], [data-animate-modal-popup]');
    if (!panel || !visible(panel) || panel.matches(chatArea) || panel.querySelector(chatArea)) continue;

    for (const selector of nameSelectors) {
      const candidates = [...panel.querySelectorAll(selector)].map(nameFrom).filter(Boolean);
      if (!candidates.length) continue;
      for (const name of candidates) names.add(name);
      break;
    }
  }

  return names.size === 1 ? [...names][0] : "";
}
