// SPDX-License-Identifier: AGPL-3.0-only
// Runs before every test file: a warning's first message goes out at once unless a test turns
// the hold on (setWarningMessageHold(WARNING_MESSAGE_HOLD_MS)); an anomaly alert opens as soon
// as its period exists unless a test turns its hold on (setAnomalyHold(ANOMALY_HOLD_MS)).
import { setWarningMessageHold } from '../src/modules/alerts/state-machine.js';
import { setAnomalyHold } from '../src/modules/anomaly/alerts.js';

setWarningMessageHold(0);
setAnomalyHold(0);
