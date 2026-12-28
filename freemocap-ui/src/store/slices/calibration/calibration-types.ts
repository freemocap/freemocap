import {z} from 'zod';
import {CalibrationCameraDataSchema, CalibrationSolverMethodSchema, CalibrationCreationAlignmentMethodSchema, LoadedCalibrationSchema, type CalibrationSolverMethod} from '@freemocap/client/recording';
export * from '@freemocap/client/recording';

export enum CalibrationBoardMode { AUTO = "auto", EXPLICIT = "explicit" }


export const CALIBRATION_SOLVER_LABELS: Record<CalibrationSolverMethod, string> = {
    [CalibrationSolverMethodSchema.enum.anipose]: 'Anipose',
};

export interface CharucoBoardConfig {
    squares_x: number;
    squares_y: number;
    square_length_mm: number;
}

export interface CalibrationConfig {
    boardMode: CalibrationBoardMode;
    charucoBoard: CharucoBoardConfig;
    minSharedViewsPerCamera: number;
    autoStopOnMinViewCount: boolean;
    solverMethod: CalibrationSolverMethod;
    alignmentMethod: z.infer<typeof CalibrationCreationAlignmentMethodSchema> | null;
}

/** The answer to a click on Set Ground Plane. */
export const GroundPlaneSetSchema = z.object({
    camera_ids: z.array(z.string()),
    /** The calibration in use, which stands on the board now. */
    calibration: LoadedCalibrationSchema.nullable(),
    /** Why the calibration in use was left as it is. */
    kept_calibration: z.string().nullable(),
});
export type GroundPlaneSet = z.infer<typeof GroundPlaneSetSchema>;

export const SceneCalibrationSchema = z.object({
    /** `index` is the one the camera goes by now, `color` as #rrggbb the one around its image. */
    cameras: z.array(CalibrationCameraDataSchema.extend({index: z.number().int().nullable(), color: z.string()})),
});
export type SceneCalibration = z.infer<typeof SceneCalibrationSchema>;
export const CalibrationSceneSchema = z.object({
    calibration: SceneCalibrationSchema.nullable(),
    referenceTransform: z.array(z.number()).length(16).nullable(),
});
export type CalibrationScene = z.infer<typeof CalibrationSceneSchema>;
