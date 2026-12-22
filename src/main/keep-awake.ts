// While a write runs the computer must not go to sleep: a board, card or
// drive is left half written then. The screen may still go dark. No Electron
// here, so the tests use it.

export interface Blocker {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): unknown;
}

/** Returns the switch: on while a write runs, off when it has ended. */
export function keepAwake(blocker: Blocker): (on: boolean) => void {
  let id: number | null = null;
  return (on) => {
    if (on && id === null) id = blocker.start('prevent-app-suspension');
    else if (!on && id !== null) { blocker.stop(id); id = null; }
  };
}
