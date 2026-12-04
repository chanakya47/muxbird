// When to ask on × and before quitting. Pure: src/closerules.test.ts.

/** Every settings file written before 1.7.0 contains this line, written by Muxbird and never chosen by the user. */
const OLD_TEMPLATE_LINE = /"closeToTray": false,\s+\/\/ the window's × hides to the tray; quit from the tray menu or Ctrl\+Alt\+Shift\+Q/;

/** Ask what × should do only if the user never decided: the value is null, or it is the untouched old template line. */
export function shouldAskOnClose(value: boolean | null, configText: string | null, alreadyAnswered: boolean): boolean {
  if (value === null) return true;
  return !alreadyAnswered && value === false && !!configText && OLD_TEMPLATE_LINE.test(configText);
}

export function quitQuestion(workingAgents: number, busyTerminals: number): string | null {
  if (workingAgents) return `${workingAgents} agent${workingAgents > 1 ? "s are" : " is"} still working. Quit anyway?`;
  if (busyTerminals) return `${busyTerminals} terminal${busyTerminals > 1 ? "s are" : " is"} still running a command. Quit Muxbird anyway?`;
  return null;
}
