// SPDX-License-Identifier: GPL-3.0-or-later
// Worker-only one-way latch. A response cannot choose the conversation or ID.
export function reporter(nonce: string, main: number, call: string) {
  let used = false;
  return {
    consume(input: string, conversation: number, id: string) {
      if (
        used ||
        !nonce ||
        !call ||
        !Number.isSafeInteger(main) ||
        main < 1 ||
        input !== nonce ||
        conversation !== main ||
        id !== call
      )
        return false;
      used = true;
      return true;
    },
    permitsResult(
      current: number,
      result: { toolCallId: string; isError?: boolean },
    ): boolean {
      return (
        used &&
        current === main &&
        result.toolCallId === call &&
        result.isError === false
      );
    },
  };
}
