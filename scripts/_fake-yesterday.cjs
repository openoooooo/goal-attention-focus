/**
 * Fake "yesterday" clock for the carry verification (step13b).
 *
 * That instance runs through `node --require`, which only takes CommonJS; this
 * file is that loader. It makes `new Date()` (no arguments) and `Date.now()`
 * read as a fixed instant one day before the real one, while argument-carrying
 * constructions (`new Date(ms)`, `new Date(string)`, UTC getters) behave
 * normally. Nothing else about the process changes.
 *
 * The offset is computed once at load: `realNow - 24h`.
 */
'use strict';

const SHIFT = 24 * 60 * 60 * 1000;
const RealDate = Date;

/** Date whose "now" is one day earlier. */
class FakeDate extends RealDate {
  /**
   * @param {...any} args - forwarded to Date; none = the shifted now.
   */
  constructor(...args) {
    if (args.length === 0) super(RealDate.now() - SHIFT);
    else super(...args);
  }

  /** The shifted current instant. */
  static now() {
    return RealDate.now() - SHIFT;
  }
}

global.Date = FakeDate;
