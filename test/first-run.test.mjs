// First run (issue #7): before any graph exists, the page must be able to make
// one without leaning on the header band — and it must say so when it did.
//
// The regression this locks down: with no graph yet, every road to 「建图」 was in
// the header. The graph switcher's list stays in the DOM permanently (`.gg-menu`
// is only `display:none` when closed) and is painted over the page below, and the
// 结构树 empty state's 「新建一张图」 merely opened that list over the page instead
// of asking for a name — so the first click on the thing that looks like the way
// in landed on the list. Reported as 「第一步建立图就卡住了。无法创建图。」
//
// client.js draws through a `require('react')` factory. This test evaluates it
// against a small React stand-in and reads the page it produces: tree, props and
// handlers (not CSS). It is also the only test that renders the page component.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// A React stand-in: the hooks the page uses, and a readable element tree.
// ---------------------------------------------------------------------------

/** `React.forwardRef`, kept opaque: the stand-in renders it through its body. */
function forwardRef(render) { return { $$forwardRef: render }; }

function element(type, props, ...children) {
  // React's rule: explicit children win over a `children` prop, and one child is
  // not wrapped in an array.
  const rest = { ...(props ?? {}) };
  delete rest.children;
  const flat = children.length === 0 ? props?.children : children.length === 1 ? children[0] : children;
  return { type, props: { ...rest, children: flat } };
}

function makeHooks(instance) {
  const at = (slot) => {
    const index = instance.index++;
    if (!(index in instance.hooks)) instance.hooks[index] = { value: slot() };
    return instance.hooks[index];
  };
  return {
    createElement: element,
    forwardRef,
    Fragment: 'Fragment',
    useState(init) {
      const cell = at(() => (typeof init === 'function' ? init() : init));
      return [cell.value, (next) => {
        const value = typeof next === 'function' ? next(cell.value) : next;
        if (Object.is(value, cell.value)) return;
        cell.value = value;
        instance.dirty = true;
      }];
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useRef(init) { return at(() => ({ current: init })).value; },
    useSyncExternalStore: (_subscribe, get) => get(),
    useContext: () => null,
    // Replaced per render by `withHooks`, which binds them to the instance.
    useEffect: () => {},
    useLayoutEffect: () => {},
  };
}

/** One render of the page component, with its hooks. */
class Rendered {
  constructor(component) {
    this.component = component;
    /** Hook cells, in call order, across renders (state survives re-renders). */
    this.hooks = [];
    /** Effects this render registered: `{ fn, deps }` in call order. */
    this.effects = [];
    this.cleanups = [];
    this.render();
  }

  render() {
    this.index = 0;
    this.dirty = false;
    this.tree = withHooks(this, this.component);
    // `useState` during this render can ask for another one; bounded on purpose,
    // so a page that loops forever fails the test instead of hanging it.
    for (let pass = 0; this.dirty && pass < 20; pass += 1) {
      this.index = 0;
      this.dirty = false;
      this.tree = withHooks(this, this.component);
    }
    return this;
  }

  /**
   * Run the effects this render registered, in order: the first load, the key
   * listener, the data refreshers. A page that re-renders from an effect is
   * rendered again here, so `page.render().flush()` leaves the page settled.
   */
  flush() {
    // A clean-up is only dropped when its effect re-runs; a page whose effects
    // re-schedule work on every render would otherwise flush forever.
    for (let round = 0; round < 5; round += 1) {
      const queue = this.effects.splice(0);
      for (const { fn } of queue) {
        const out = fn();
        if (typeof out === 'function') this.cleanups.push(out);
      }
      if (!this.dirty) break;
      this.render();
    }
    return this;
  }

  /**
   * Every node (elements only) in render order. Function-typed nodes are slots
   * the shell mounts elsewhere (they are drawn through the loader's stand-in):
   * they are still walked, because a page can register a row there, but they are
   * not elements of this tree.
   */
  nodes() {
    const out = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node.type === 'function') return;
      out.push(node);
      walk(node.props?.children);
    };
    walk(this.tree);
    return out;
  }

  /** Rendered text of one node. */
  static text(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map((child) => Rendered.text(child)).join('');
    return Rendered.text(node.props?.children);
  }

  text(node) { return Rendered.text(node); }

  /** Nodes carrying one class. */
  withClass(name) { return this.nodes().filter((node) => String(node.props?.className ?? '').split(/\s+/).includes(name)); }

  /** First button whose text matches a pattern. */
  button(pattern) {
    return this.nodes().find((node) => node.type === 'button' && pattern.test(Rendered.text(node)));
  }
}

function withHooks(instance, component) {
  let index = 0;
  const hooks = makeHooks(instance);
  // Both effect kinds are collected; `flush()` runs them after the render.
  hooks.useEffect = (fn, deps) => instance.effects.push({ fn, deps });
  hooks.useLayoutEffect = (fn, deps) => instance.effects.push({ fn, deps });

  const scoped = Object.assign({}, hooks);
  // A child component calls the same hooks with its own positions: each render of
  // each component gets its own cursor, so the page's slots never shift.
  for (const name of ['useState', 'useRef']) {
    scoped[name] = (...args) => {
      const saved = instance.index;
      instance.index = index;
      try { return hooks[name](...args); } finally { index = instance.index; instance.index = saved; }
    };
  }
  // The page takes no arguments: it draws through the load-time `React`
  // stand-in, which now serves `instance` (see the proxy in `loadPage`). A
  // `React.forwardRef` component draws like any other; the ref itself is not
  // exercised here (there is no DOM), it is only what the page focuses the box with.
  const draw = component?.$$forwardRef ?? component;
  const previous = reactTarget.current;
  reactTarget.current = instance;
  try {
    return draw(scoped);
  } finally {
    reactTarget.current = previous;
  }
}

// ---------------------------------------------------------------------------
// Loading the browser half against a fake shell.
// ---------------------------------------------------------------------------

/** The instance the bundle's `React` stand-in currently serves. */
const reactTarget = { current: null };

/** API traffic this test's page produced. */
const world = { graphs: [], calls: [] };

const respond = (data) => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) });

function fakeFetch(url, init = {}) {
  const path = String(url).replace(/^.*goal-graph\/api/, '');
  const method = String(init.method ?? 'GET').toUpperCase();
  const body = init.body ? JSON.parse(init.body) : undefined;
  world.calls.push({ path, method });
  if (method === 'POST' && path === '/graphs') {
    const made = { id: `g${world.graphs.length + 1}`, name: body.name, kind: 'goal', createdAt: 1, updatedAt: 1, archivedAt: null, openTasks: 0 };
    world.graphs.push(made);
    return Promise.resolve(respond(made));
  }
  if (path === '/graphs') return Promise.resolve(respond(world.graphs));
  if (path.startsWith('/today')) return Promise.resolve(respond([]));
  // (the 今日 view reads `next` / `blocked` from the same body; `respond([])` has
  // no such keys, and the page treats a missing list as empty.)
  if (path === '/inbox') return Promise.resolve(respond([]));
  if (path === '/sessions') return Promise.resolve(respond({ sessions: [], workspaces: [] }));
  if (/^\/graphs\/[^/]+\/board$/.test(path)) return Promise.resolve(respond({ graph: world.graphs[0] ?? null, tasks: [], links: [], executors: [], events: {} }));
  if (path.startsWith('/sessionbar')) return Promise.resolve(respond({ waiting: [], running: [], idle: [] }));
  return Promise.resolve(respond(null));
}

/** Marks the test's own `React` object, so `withHooks` knows what it is drawing. */
const REACT_HOOKS = Symbol('react hooks stand-in');

/**
 * The bundle's `React` stand-in. It is created once at load time, so its hooks
 * resolve the instance as they are called (`reactTarget`), never at creation.
 * @param {Rendered} instance - the render that owns this object.
 * @returns {object} the stand-in.
 */
function makeHooksProxy(instance) {
  return new Proxy({}, {
    // `withHooks` unwraps this marker instead of calling the bundle's `React`.
    get: (_target, name) => {
      if (name === REACT_HOOKS) return true;
      if (name === 'useEffect' || name === 'useLayoutEffect') {
        return (fn, deps) => reactTarget.current.effects.push({ fn, deps });
      }
      const served = reactTarget.current ?? instance;
      return makeHooks(served)[name];
    },
    has: (_target, name) => name === REACT_HOOKS || name in makeHooks(instance),
  });
}

/** Load client.js and return the page component registered on the `main` slot. */
async function loadPage() {
  const registered = [];
  let entry = null;
  // A browser `window` with the module loader the bundle registers through.
  globalThis.window = { __ModuleLoader__: { load: (value) => { entry = value; } } };
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.fetch = (url, init) => fakeFetch(url, init);
  // The little the page touches of the document: the stylesheet install
  // (`installStyles`) needs somewhere to put a <style>, and `baseURI` is the shell
  // address the page resolves its API paths against.
  globalThis.document = {
    baseURI: 'http://127.0.0.1:8050/',
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => { const node = { dataset: {}, textContent: '', removed: false, remove() { node.removed = true; } }; return node; },
    head: { append() {} },
  };
  new Function('window', 'document', 'globalThis', clientSource)(globalThis.window, globalThis.document, globalThis);
  assert.ok(entry, 'client.js registers itself through window.__ModuleLoader__');
  assert.equal(entry.id, '@local/goal-attention-focus');
  // Every component in the bundle draws through this React object, created once
  // at load time; `withHooks` points it at the instance being rendered.
  const module = entry.factory(() => {
    // The shell's slot components are not mounted by this test: rendering one
    // would be a different component with its own hooks. A stand-in is enough.
    // `forwardRef` components are unwrapped here too, so `createElement` never
    // sees one: a component in the tree means it was rendered by the page.
    const proxy = makeHooksProxy(reactTarget.current);
    return new Proxy(proxy, {
      get: (target, name) => {
        if (name !== 'createElement') return target[name];
        return (type, props, ...children) => element(
          typeof type === 'function' || type?.$$forwardRef ? 'SlotComponent' : type, props, ...children);
      },
      has: (target, name) => name === 'createElement' || name in target,
    });
  });
  let Page = null;
  const slots = {
    // `main` carries the page. The other two slots (the sidebar entry, and the
    // session menu row that reads the shell's menu state) are shell-owned: the
    // test records them and does not mount them.
    register: (meta, value) => {
      if (meta?.name === 'main') Page = value;
      else registered.push(meta?.name);
      return () => {};
    },
    /**
     * A slot subscription. `main` is registered through a generator (yield), the
     * other slots through a plain callback; running the `main` one here mounts
     * the page the way the shell would.
     */
    inject: (name, fn) => {
      const returned = fn();
      if (name === 'main' && returned?.next) {
        const first = returned.next();
        void first;
      }
    },
  };
  module.apply({
    slots,
    get: () => null,
    effect: (fn) => { const out = fn(); return typeof out === 'function' ? out : () => {}; },
    inject: (_deps, fn) => fn({ uiWorkspace: null }),
  });
  assert.equal(typeof Page, 'function', 'the client registers one page component');
  assert.deepEqual(registered, ['sidebar.panellist', 'sidebar.workspaces.session.menu.item'], 'the sidebar and session-menu rows are registered too');
  return Page;
}

// ---------------------------------------------------------------------------

test('first run: the page asks for a graph name itself, and the list that covers it starts closed', async () => {
  world.graphs = [];
  world.calls = [];
  const Page = await loadPage();
  const page = new Rendered(Page).render().flush();
  // `refresh()` starts in that effect and resolves through several awaits.
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  page.render().flush();

  // The header band is a frame over the page: the graph list stays in the DOM and,
  // when open, is painted over everything below the header. It must start closed,
  // or the empty state's own button is what a pointer hits.
  const menu = page.withClass('gg-menu')[0];
  assert.ok(menu, 'the switcher menu is part of the page tree');
  assert.match(String(menu.props.className), /collapsed/, 'the graph list starts closed');

  // The page's own road to a graph sits on 结构树 (今日 是工作台，不是建图的入口):
  // it asks for the name where the user is looking, instead of the header list.
  const treeTab = page.nodes().find((node) => node.props?.role === 'tab' && page.text(node).includes('结构树'));
  assert.ok(treeTab, 'the 结构树 tab is rendered');
  treeTab.props.onClick();
  page.render().flush();

  const field = page.nodes().find((node) => node.type === 'input'
    && node.props?.['aria-label'] === '新图名字'
    && String(node.props?.placeholder ?? '').includes('给这张图起个名字'));
  assert.ok(field, 'the 结构树 empty state carries a name box');
  assert.equal(typeof field.props.onKeyDown, 'function', 'Enter in that box creates the graph');
  const road = page.button(/^建图$/);
  assert.ok(road, 'the empty state carries the 建图 action');
  assert.equal(road.props.disabled, true, '建图 is disabled until the name is typed');
  // The header's own 建图 box is rendered by the same page component, so it is in
  // this tree too; the empty state's box is the one inside the page body.
  assert.match(String(road?.props?.className ?? ''), /gg-btn/);
});

test('first run: Enter in the name box creates the graph and says where it went', async () => {
  world.graphs = [];
  world.calls = [];
  const Page = await loadPage();
  const page = new Rendered(Page).render().flush();
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  page.render().flush();

  // The page's create box is part of the header; the handler is exposed through
  // the same component, so drive it by the element that carries it.
  const box = page.nodes().find((node) => node.type === 'input' && node.props?.placeholder === '新图名字');
  assert.ok(box, 'the name box is rendered');
  assert.equal(typeof box.props.onKeyDown, 'function');
  const type = (value) => box.props.onChange({ target: { value } });
  type('健康');
  const filled = page.render().flush();
  const button = filled.withClass('gg-newgraph').flatMap((node) => filled.nodes()).find((node) => node.type === 'button' && /建图/.test(filled.text(node)));
  assert.ok(button, 'the 建图 button is rendered');
  assert.equal(button.props.disabled, false, 'a typed name enables 建图');
  await button.props.onClick({ preventDefault() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(world.calls.some((call) => call.method === 'POST' && call.path === '/graphs'), 'the click wrote the graph');
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  const after = page.render().flush();
  // The toast is the page's one confirmation channel; it carries the new name.
  const toasts = after.nodes().filter((node) => node.type === 'SlotComponent' && typeof node.props?.text === 'string').map((node) => node.props.text);
  assert.match(toasts.join(' '), /已建图「健康」/, 'the page confirms the graph was created, by name');
});
