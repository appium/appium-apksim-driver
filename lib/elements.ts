/** Assign stable native references and reject recycled or stale views. @module elements */
import {errors} from 'appium/driver.js';

import {ELEMENT_KEY, MAX_ELEMENT_REFERENCES} from './constants.js';
import {isEditor, type Item, type Tree} from './source.js';

/** Return native bounds in WebDriver coordinates. */
export function elementRect({bounds}: Item) {
  if (!bounds) {
    throw new errors.ElementNotInteractableError();
  }
  const [x, y, right, bottom] = bounds;
  return {x, y, width: right - x, height: bottom - y};
}

/** Session-local IDs are never reused, including across app restarts. */
export class ElementRegistry {
  reset() {
    this.refs.clear();
    this.idsByPath.clear();
  }

  resolve(tree: Tree, id: string) {
    const ref = this.refs.get(id);
    const item = ref && tree.all.find((item) => item.path === ref.path);
    if (!item || identity(item) !== ref.identity) {
      if (ref) {
        this.idsByPath.delete(ref.path);
      }
      this.refs.delete(id);
      throw new errors.StaleElementReferenceError();
    }
    return item;
  }

  reference(node?: Item) {
    if (!node) {
      throw new errors.NoSuchElementError();
    }
    return this.references([node])[0];
  }

  references(nodes: Item[]) {
    const results = nodes.map((node) => {
      const signature = identity(node);
      const previous = this.idsByPath.get(node.path);
      if (previous && this.refs.get(previous)?.identity === signature) {
        return {[ELEMENT_KEY]: previous};
      }
      if (previous) {
        this.refs.delete(previous);
      }
      const id = String(++this.nextId);
      this.idsByPath.set(node.path, id);
      this.refs.set(id, {path: node.path, identity: signature});
      return {[ELEMENT_KEY]: id};
    });

    // An existing ID might occur late in the response. Evict only after collecting all IDs.
    if (this.refs.size > MAX_ELEMENT_REFERENCES) {
      const keep = new Set(results.map((ref) => ref[ELEMENT_KEY]));
      for (const [id, ref] of this.refs) {
        if (this.refs.size <= Math.max(MAX_ELEMENT_REFERENCES, keep.size)) {
          break;
        }
        if (keep.has(id)) {
          continue;
        }
        this.idsByPath.delete(ref.path);
        this.refs.delete(id);
      }
    }
    return results;
  }

  private nextId = 0;
  private readonly refs = new Map<string, {path: string; identity: string}>();
  private readonly idsByPath = new Map<string, string>();
}

function identity({view, inList}: Item) {
  const values = [view.class, view.resourceId, view.id, view.testTag, view.virtualId, view.desc];
  if (inList && !isEditor(view.class)) {
    values.push(view.text);
  }
  return JSON.stringify(values);
}
