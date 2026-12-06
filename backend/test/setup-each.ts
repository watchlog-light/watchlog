// SPDX-License-Identifier: AGPL-3.0-only
// Runs before every test file: a warning's first message goes out at once unless a test turns
// the hold on (setWarningMessageHold(WARNING_MESSAGE_HOLD_MS)).
import { setWarningMessageHold } from '../src/modules/alerts/state-machine.js';

setWarningMessageHold(0);
