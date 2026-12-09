/**
 * The two vulnerability-fix registers — the reviewer map and the not-a-bump rulings — over an in-memory store, for
 * unit tests: the REAL ports and register orchestration with the real retired-file reads and decoders, the database
 * alone swapped (`./singletonRegisterFixture.ts`).
 */
import { type NotABumpPort, notABumpDomainSeams, notABumpPortOver } from "../live/vuln/notABumpPort.js";
import { type VulnReviewerPort, vulnReviewerDomainSeams, vulnReviewerPortOver } from "../live/vuln/reviewerMapStore.js";
import { singletonRegister } from "../store/singletonRegister.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
  unavailableSingletonRegisterSeams,
} from "./singletonRegisterFixture.js";

/**
 * The reviewer-map port over an in-memory store.
 *
 * @param store the in-memory store, so a test can seed a row or read it back; omitted, a fresh empty one
 * @returns the port
 */
export function memoryVulnReviewerPort({
  store = memorySingletonStore(),
}: {
  store?: MemorySingletonStore;
} = {}): VulnReviewerPort {
  return vulnReviewerPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...vulnReviewerDomainSeams(), store }) }),
  });
}

/**
 * The reviewer-map port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `REVIEWER_MAP_STORE_UNAVAILABLE`
 */
export function unavailableVulnReviewerPort(): VulnReviewerPort {
  return vulnReviewerPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(vulnReviewerDomainSeams()) }),
  });
}

/**
 * The not-a-bump port over an in-memory store.
 *
 * @param store the in-memory store, so a test can seed a row or read it back; omitted, a fresh empty one
 * @returns the port
 */
export function memoryNotABumpPort({
  store = memorySingletonStore(),
}: { store?: MemorySingletonStore } = {}): NotABumpPort {
  return notABumpPortOver({
    register: singletonRegister({ seams: memorySingletonRegisterSeams({ ...notABumpDomainSeams(), store }) }),
  });
}

/**
 * The not-a-bump port over a store that cannot be opened.
 *
 * @returns the port, every operation of which answers `NOT_A_BUMP_STORE_UNAVAILABLE`
 */
export function unavailableNotABumpPort(): NotABumpPort {
  return notABumpPortOver({
    register: singletonRegister({ seams: unavailableSingletonRegisterSeams(notABumpDomainSeams()) }),
  });
}
