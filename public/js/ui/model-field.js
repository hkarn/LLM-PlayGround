/* LLM PlayGround: UI component: a model id field with the loaded models as suggestions (AI Group Chat, the games). */
import { modelsIn } from '../core/models.js';
import { comboBox } from './combo.js';
import { el } from './dom.js';

// A model field with the loaded chat models as suggestions (ui/combo.js): every model when the
// field gets focus, even with a model already in it, narrowed once the user types. The list is read
// each time it opens, since models may load (or the provider change) after the app opens. A pick
// fires "change", as typing does when the field is left.
export function modelField(attrs, kind = 'chat') {
  const input = el('input', { name: 'model', ...attrs });
  const combo = comboBox(input, {
    label: kind === 'decision' ? 'Decision models' : 'Chat models',
    // The model's name first, the provider after it, sorted by name, so "haiku" or "qwen" finds a
    // model whatever its provider.
    items: () => modelsIn(kind).map((m) => {
      const id = m.id.replace(/^~/, '');
      const cut = id.lastIndexOf('/');
      return { value: m.id, label: cut < 0 ? id : id.slice(cut + 1), note: cut < 0 ? '' : id.slice(0, cut) };
    }).sort((a, b) => a.label.localeCompare(b.label)),
    pick: (value) => {
      combo.hide();
      if (value === undefined) return; // Enter with nothing highlighted: keep what is typed
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    empty: () => (modelsIn(kind).length ? 'No match in the loaded models. You can still type any model id.' : 'Load models to see suggestions, or type a model id.'),
  });
  return { input, wrap: combo.wrap };
}
