/**
 * A monitor test's own view of the hand register: what the test home's fixture register holds, read whole and
 * synchronously, so an assertion can look at the register without being made async.
 */
import { type HandRegisterRead, type HandRowsRead, openStepsOf } from "../../../hand/store.js";
import { handRowsReadOf } from "../../../hand/storedRegister.js";
import { fileStoredHandRegister } from "../../handRegisterFixture.js";

/**
 * Every row, skipped line and retirement the fixture register holds.
 *
 * @param home the test home
 * @returns the rows read, as the store's own reader answers them
 */
export function rowsInRegister({ home }: { home: string }): HandRowsRead {
  return handRowsReadOf({ stored: fileStoredHandRegister({ home }) });
}

/**
 * The open steps, posted ids and unparseable lines of the fixture register.
 *
 * @param home the test home
 * @returns what the store's own open-steps reader answers
 */
export function openInRegister({ home }: { home: string }): HandRegisterRead {
  return openStepsOf({ read: rowsInRegister({ home }) });
}
