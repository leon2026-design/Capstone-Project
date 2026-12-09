'use strict';
(function () {
  function applyMediabaseFields(plan) {
    const doc = this && this.document ? this.document : document;
    const form = doc.getElementById('mediabase-form');
    if (!form) throw new Error('Mediabase form not found.');

    for (const [name, value] of Object.entries(plan.text)) {
      const input = form.elements.namedItem(name);
      if (!input || !(input.tagName === 'INPUT' || input.tagName === 'TEXTAREA')) {
        throw new Error('Missing form field: ' + name);
      }
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    for (const [name, value] of Object.entries(plan.radios)) {
      const inputs = Array.from(form.querySelectorAll('input[type="radio"]'))
        .filter(input => input.name === name);
      if (!inputs.length ||
          value !== null && !inputs.some(input => input.value === value)) {
        throw new Error('Missing radio choice: ' + name);
      }
      for (const input of inputs) {
        input.checked = value !== null && input.value === value;
      }
    }
  }

  // The local browser UI and the Node form automation share the same field mapping.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { applyMediabaseFields };
  }
  if (typeof window !== 'undefined') {
    window.MediabaseFormFields = { applyMediabaseFields };
  }
})();
