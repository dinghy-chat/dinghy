// Render one hook at a time. State and refs survive a rerender. Changed effects clean up first.
type Slot = { value: unknown; deps: unknown[] | undefined; cleanup?: (() => void) | undefined };
const slots: Slot[] = [];
let index = 0;

export function resetHooks() {
  for (const slot of slots) slot.cleanup?.();
  slots.length = 0;
  index = 0;
}

export function render<T>(run: () => T): T {
  index = 0;
  return run();
}

function keep(make: () => unknown, deps?: unknown[]) {
  const at = index++;
  const kept = slots[at];
  if (
    deps &&
    kept?.deps?.length === deps.length &&
    kept.deps.every((dep, i) => Object.is(dep, deps[i]))
  )
    return kept.value;
  kept?.cleanup?.();
  const value = make();
  slots[at] = { value, deps };
  return value;
}

function effect(run: () => undefined | (() => void), deps?: unknown[]) {
  const cleanup = keep(run, deps);
  const slot = slots[index - 1];
  if (slot && typeof cleanup === "function") slot.cleanup = cleanup as () => void;
}

export const hooks = {
  useState(initial: unknown) {
    const at = index++;
    slots[at] ??= {
      value: typeof initial === "function" ? initial() : initial,
      deps: [],
    };
    const state = slots[at];
    const set = (next: unknown) => {
      state.value = typeof next === "function" ? next(state.value) : next;
    };
    return [state.value, set];
  },
  useRef: (current: unknown) => keep(() => ({ current }), []),
  useMemo: keep,
  useCallback: (callback: unknown, deps: unknown[]) => keep(() => callback, deps),
  useEffect: effect,
  useLayoutEffect: effect,
};
