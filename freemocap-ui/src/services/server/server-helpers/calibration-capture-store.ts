import type {CalibrationCapture} from '../transport/message-contract';
import {ThrottledNotifier} from './throttled-notifier';

/** The calibration being recorded, for panels that people read. After the recording its last state stays, since the
 *  finished calibration is made from it. */
export class CalibrationCaptureStore {
    private latest: CalibrationCapture | null = null;
    private shown: CalibrationCapture | null = null;
    private readonly notifier = new ThrottledNotifier(() => { this.shown = this.latest; }, 100);

    readonly subscribe = this.notifier.subscribe;
    readonly getSnapshot = (): CalibrationCapture | null => this.shown;

    receive(capture: CalibrationCapture | null): void {
        if (capture === null) return;
        this.latest = capture;
        this.notifier.changed();
    }

    /** Another recording begins. */
    clear(): void {
        this.latest = this.shown = null;
        this.notifier.changed();
    }
}
