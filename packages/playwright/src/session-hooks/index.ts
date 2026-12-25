import type { HumanPlugin } from '@humanjs/core';

/** The hooks that run around an action. `install` is not one: it runs before there are any. */
type ActionHook = 'beforeAction' | 'afterAction' | 'onError';

/**
 * Calls one hook on every plugin that has it, in registration order. `call`
 * makes the call; awaiting it resolves when the last hook has finished, and
 * never rejects.
 */
export type HookRunner = (
  hook: ActionHook,
  call: (plugin: HumanPlugin) => void | Promise<void>,
) => Promise<void>;

/**
 * Keeps plugins on the outside of the actions they watch.
 *
 * A hook that throws is a problem with the plugin. It must not turn a click
 * that landed into a failed one, or keep the next plugin from hearing about
 * it. So the error stops here. It is reported the first time, naming the
 * plugin and the hook; a logger that fails on every action would otherwise
 * bury the output of the run.
 */
export function createHookRunner(plugins: readonly HumanPlugin[]): HookRunner {
  const reported = new Map<HumanPlugin, Set<ActionHook>>();

  const report = (plugin: HumanPlugin, hook: ActionHook, error: unknown): void => {
    const hooks = reported.get(plugin) ?? new Set();
    if (hooks.has(hook)) return;
    reported.set(plugin, hooks.add(hook));
    console.warn(
      `humanjs: plugin "${plugin.name}" threw in ${hook}. Actions are not affected; ` +
        'further errors from this hook are not reported.',
      error,
    );
  };

  return async (hook, call) => {
    for (const plugin of plugins) {
      try {
        await call(plugin);
      } catch (error) {
        report(plugin, hook, error);
      }
    }
  };
}
