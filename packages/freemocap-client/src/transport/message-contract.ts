// transport/message-contract.ts
//
// The message-model contract: one Zod discriminated union over the five message
// kinds of the self-describing CBOR wire. Single source of truth for the wire's
// message shapes — the backend encodes to it (cbor2, message_model.py) and the
// frontend validates against it (cbor-x + Zod).
//
// The frame is a fully self-describing document: it carries the coordinate
// convention, the calibrated cameras, the model definitions (segments +
// landmarks), the per-frame model instances, the tracker observations, and the
// image — all in ONE message. A single frame decodes AND renders with zero
// prior state (there is no decode-vs-render split and no held descriptor).
//
// Envelope (every message): kind, version, timestamp, sequence — full names,
// never abbreviated. 'kind' is the discriminator. An unknown kind or an
// unsupported version is skipped + logged (fail soft — inbound data); a malformed
// payload for a KNOWN kind at a SUPPORTED version is a defect and throws.

import { z } from "zod";
import { WireLogRecordSchema } from "./log-record.js";

// ── Envelope ────────────────────────────────────────────────────────────
export const ENVELOPE = {
  version: z.number().int().nonnegative(),
  timestamp: z.number().finite(),
  sequence: z.number().int().nonnegative(),
} as const;

// ── Frame payload primitives ────────────────────────────────────────────

/** A segment's primary axis: the axis from its origin to its distal point
 *  (where the child connects, or the tip for a leaf). A signed basis axis name,
 *  or a normalized 3-vector. */
export const PrimaryAxisSchema = z.union([
  z.enum(["x", "y", "z", "-x", "-y", "-z"]),
  z.tuple([z.number(), z.number(), z.number()]),
]);
export type PrimaryAxis = z.infer<typeof PrimaryAxisSchema>;

export const CoordinateConventionSchema = z.object({
  units: z.string(),
  handedness: z.string(),
  up_axis: z.string(),
  forward_axis: z.string(),
  rotation_frame: z.string(),
  rotation_form: z.string(),
});

export const CameraIntrinsicsSchema = z.object({
  fx: z.number(),
  fy: z.number(),
  cx: z.number(),
  cy: z.number(),
  k1: z.number(),
  k2: z.number(),
  p1: z.number(),
  p2: z.number(),
});

export const CameraExtrinsicsSchema = z.object({
  quaternion_wxyz: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  translation: z.tuple([z.number(), z.number(), z.number()]),
});

/** How a live camera was matched to the loaded calibration. `unmatched` is a normal
 *  state, not an error - cameras get replugged and the calibration on hand often does not
 *  describe them. Such a camera still streams images and 2D overlays (its `image_size` is
 *  live and correct); it just carries no intrinsics/extrinsics and cannot be triangulated.
 *  `estimated` comes from the calibration that is being recorded right now. */
export const CameraCalibrationMatchSchema = z.enum(["exact", "index", "geometry", "estimated", "unmatched"]);
export type CameraCalibrationMatch = z.infer<typeof CameraCalibrationMatchSchema>;

/** The frame's `cameras` array describes EVERY live camera, not just the calibrated ones,
 *  so a consumer can tell "no calibration for this camera" apart from "not streaming".
 *  `intrinsics`/`extrinsics` are null exactly when `match_kind` is "unmatched". */
export const CalibratedCameraSchema = z.object({
  id: z.string(),
  index: z.number().int(),
  rotation: z.enum(["none", "clockwise_90", "rotate_180", "counterclockwise_90"]),
  image_size: z.tuple([z.number().int(), z.number().int()]),
  intrinsics: CameraIntrinsicsSchema.nullable(),
  extrinsics: CameraExtrinsicsSchema.nullable(),
  world_position: z.tuple([z.number(), z.number(), z.number()]),
  world_orientation: z.array(z.tuple([z.number(), z.number(), z.number()])),
  match_kind: CameraCalibrationMatchSchema,
  /** The calibration camera this one was bound to. Differs from `id` only when matched by
   *  index, which means the intrinsics may belong to a different physical camera. */
  calibration_camera_id: z.string().nullable(),
});

/** One segment of the DIMENSIONLESS model. `length_proportion` is the segment's length as
 *  a fraction of whatever the model's `scale_reference_name` names, so the same model
 *  describes any subject; multiply by the instance's `fitted_scale_mm` for millimetres, or
 *  prefer the per-frame SEGMENT_LENGTHS channel, which carries every segment's fitted
 *  length. */
export const RestSegmentSchema = z.object({
  name: z.string(),
  parent: z.string().nullable(),
  primary_axis: PrimaryAxisSchema,
  rest_orientation: z.tuple([z.number(), z.number(), z.number(), z.number()]), // wxyz
  length_proportion: z.number(),
  is_fully_specified: z.boolean(),
});
export type RestSegment = z.infer<typeof RestSegmentSchema>;

export const RestLandmarkSchema = z.object({
  name: z.string(),
  rest_position: z.tuple([z.number(), z.number(), z.number()]).optional(),
});
export type RestLandmark = z.infer<typeof RestLandmarkSchema>;

/** A named set of landmarks, with its colour already resolved from the model's tags.
 *  Colour resolution happens backend-side, so no client needs the palette and swapping
 *  the palette recolours every client at once. */
export const ModelLandmarkGroupSchema = z.object({
  name: z.string(),
  landmark_names: z.array(z.string()),
  color: z.string(),
});
export type ModelLandmarkGroup = z.infer<typeof ModelLandmarkGroupSchema>;

/** A named set of landmark EDGES a client should draw. Distinct from `connections`,
 *  which joins segment origins along the joint tree — these join landmarks, which is the
 *  only kind of edge a one-segment model (a charuco board) has. */
export const ModelConnectionGroupSchema = z.object({
  name: z.string(),
  pairs: z.array(z.tuple([z.string(), z.string()])),
  color: z.string(),
});
export type ModelConnectionGroup = z.infer<typeof ModelConnectionGroupSchema>;

const PresentationMaterialSchema = z.object({color: z.string().regex(/^#[0-9a-fA-F]{6}$/), opacity: z.number().finite().min(0).max(1)});
const AttachedSurfaceSchema = z.object({
  positions: z.array(z.number().finite()).min(9).max(30000).refine(v => v.length % 3 === 0),
  indices: z.array(z.number().int().nonnegative()).min(3).max(60000).refine(v => v.length % 3 === 0),
  material: PresentationMaterialSchema, double_sided: z.boolean(),
}).refine(surface => surface.indices.every(i => i < surface.positions.length / 3), 'Surface index out of bounds');
export const ModelDefinitionSchema = z.object({
  /** Original mesh frame survives object normalization; matrices are row-major 4x4. */
  object_geometry: z.object({
    feature_names: z.array(z.string()), segment_name: z.string(),
    source_mesh_units: z.string(), mesh_sha256: z.string().nullable(),
    reference_unit_mm: z.number().finite().positive(),
    object_to_segment_reference: z.array(z.number().finite()).length(16),
    source_mesh_to_segment_reference: z.array(z.number().finite()).length(16),
    segment_reference_to_source_mesh: z.array(z.number().finite()).length(16),
  }).optional(),
  tracker_connections: z.array(z.tuple([z.string(), z.string()])).optional(),
  model_id: z.string(),
  segments: z.array(RestSegmentSchema),
  landmarks: z.array(RestLandmarkSchema),
  connections: z.array(z.tuple([z.string(), z.string()])),
  landmark_groups: z.array(ModelLandmarkGroupSchema).default([]),
  landmark_connections: z.array(ModelConnectionGroupSchema).default([]),
  /** Static segment-local geometry. Absence explicitly preserves legacy presentation. */
  presentation: z.object({
    attached_lines: z.array(z.object({
      segment: z.string(), authored_length: z.number().finite().positive(),
      positions: z.array(z.number().finite()).min(6).max(7680).refine(values => values.length % 6 === 0),
      material: PresentationMaterialSchema.optional(),
      surfaces: z.array(AttachedSurfaceSchema).max(8).optional(),
    })),
    excluded_origin_edges: z.array(z.tuple([z.string(), z.string()])),
    excluded_bones: z.array(z.string()),
    connection_materials: z.array(z.object({group: z.string(), material: PresentationMaterialSchema})).optional(),
  }).optional(),
  /** What this model's `1.0` means: "body_height", "square_length". Lets a client label
   *  the fitted number without hardcoding which model it is looking at. */
  scale_reference_name: z.string().default("body_height"),
});
export type ModelDefinition = z.infer<typeof ModelDefinitionSchema>;

/** One index-keyed column block: kind + columns + data (packed float32
 *  little-endian bytes, columns by names, row-major). Segment/landmark channels
 *  are index-keyed against the model's ordered symbol tables (names omitted);
 *  tracker-keypoint + derived channels carry their names inline. camera_id is
 *  present only on per-camera overlay channels. */
export const ChannelBlockSchema = z.object({
  kind: z.string(),
  columns: z.array(z.string()),
  data: z.instanceof(Uint8Array),
  sample_status: z.instanceof(Uint8Array).optional(),
  status_labels: z.array(z.string()).optional(),
  camera_id: z.string().optional(),
  names: z.array(z.string()).optional(),
  // Full-resolution (rotated) image size of this channel's coordinate space,
  // present on per-camera overlay channels (independent of calibration).
  image_size: z.tuple([z.number().int(), z.number().int()]).optional(),
});
export type ChannelBlock = z.infer<typeof ChannelBlockSchema>;

/** One per-frame OCCURRENCE of a model. Two people are two instances of one model; a
 *  person and a charuco board are two models. The model is dimensionless, so the instance
 *  is where a size lives: `fitted_scale_mm` is this occurrence's fitted size in the unit
 *  its model names. Absent while nothing has measured it — which means "no size", not
 *  "assume a default". */
export const ModelInstanceSchema = z.object({
  instance_id: z.number().int(),
  model_id: z.string(),
  channels: z.array(ChannelBlockSchema),
  fitted_scale_mm: z.number().nullish(),
});
export type ModelInstance = z.infer<typeof ModelInstanceSchema>;

export const TrackerObservationSchema = z.object({
  tracker_id: z.string(),
  handedness: z.enum(["left", "right"]).optional(),
  detector_type: z.string(),
  model_id: z.string().nullable(),
  connection_groups: z.array(ModelConnectionGroupSchema).optional(),
  channels: z.array(ChannelBlockSchema),
});
export type TrackerObservation = z.infer<typeof TrackerObservationSchema>;

// ── Frame kind ──────────────────────────────────────────────────────────

export const PipelineDiagnosticsSchema = z.object({
  length_units: z.enum(['millimeters', 'pixels']),
  reprojection: z.array(z.object({
    source_ids: z.array(z.string()), point_names: z.array(z.string()),
    units: z.enum(['pixels', 'normalized']), columns: z.tuple([z.literal('error'), z.literal('observed'), z.literal('reconstructed'), z.literal('weight')]),
    dtype: z.literal('float32_le'), data: z.instanceof(Uint8Array),
  }).superRefine((block, context) => {
    if (block.data.byteLength !== block.source_ids.length * block.point_names.length * 4 * 4) {
      context.addIssue({code: z.ZodIssueCode.custom, message: 'Diagnostic byte length does not match its axes'});
    }
  })),
  rigid_body: z.record(z.string(), z.record(z.string(), z.object({
    measured_length: z.number().finite().nonnegative().optional(),
    reference_length: z.number().finite().nonnegative().optional(),
    residual: z.number().finite().optional(), reference_kind: z.string(),
  }))),
});
export type PipelineDiagnostics = z.infer<typeof PipelineDiagnosticsSchema>;

/** Where in one camera's image board corners have been seen: a bitmap over the full-resolution image with one bit
 *  per `cell_px` square cell, rows first, highest bit first. */
export const CornerTraceSchema = z.object({
  cell_px: z.number().int().positive(),
  columns: z.number().int().positive(),
  rows: z.number().int().positive(),
  bits: z.instanceof(Uint8Array),
}).refine(trace => trace.bits.byteLength === Math.ceil(trace.columns * trace.rows / 8), 'Trace byte length does not match its cells');
export type CornerTrace = z.infer<typeof CornerTraceSchema>;

const FramesSchema = z.number().int().nonnegative();
/** The calibration being recorded, complete in every frame. A shared view is a frame in which cameras saw the board
 *  together. The errors belong to the estimate made while recording, not to the finished calibration. */
export const CalibrationCaptureSchema = z.object({
  board: z.object({
    squares_x: z.number().int().positive(),
    squares_y: z.number().int().positive(),
    square_length_mm: z.number().positive(),
    /** False until a camera has seen this board: its size may still turn out to be another one. */
    seen: z.boolean(),
  }),
  cameras: z.array(z.object({
    id: z.string(),
    sees_board: z.boolean(),
    shared_views: FramesSchema,
    /** Whether the frame's `cameras` say where this camera is. */
    placed: z.boolean(),
    trace: CornerTraceSchema,
    /** Little-endian float32 x, y, z in mm, one position per frame used, in the same frame as `cameras`. */
    position_estimates: z.instanceof(Uint8Array).refine(bytes => bytes.byteLength % 12 === 0, 'Positions need three float32 each'),
    median_error_px: z.number().nonnegative().optional(),
    p90_error_px: z.number().nonnegative().optional(),
  })),
  pairs: z.array(z.object({camera_ids: z.tuple([z.string(), z.string()]), shared_views: FramesSchema})),
  /** Absent when the calibration is not to be aligned to the board, and the user has not set a ground plane either. */
  ground_plane: z.object({
    still_frames: FramesSchema,
    longest_still_frames: FramesSchema,
    needed_frames: FramesSchema,
    applied: z.boolean(),
    /** The user said where the board lay on the ground, so it no longer has to lie still for that. */
    set_by_user: z.boolean().default(false),
  }).optional(),
  /** Why the estimate stopped. The recording and the finished calibration do not depend on it. */
  problem: z.string().optional(),
});
export type CalibrationCapture = z.infer<typeof CalibrationCaptureSchema>;

/** The turn that brings a camera back to where the calibration has it, seen from behind the camera. */
export const CameraNudgeSchema = z.object({
  camera_id: z.string(),
  right_degrees: z.number(),
  up_degrees: z.number(),
  clockwise_degrees: z.number(),
  /** What the median error of all cameras would be after it. */
  reprojection_error_px: z.number().nonnegative(),
});
export type CameraNudge = z.infer<typeof CameraNudgeSchema>;

/** How well the loaded calibration fits what the cameras saw together in the last seconds. */
export const CalibrationCheckSchema = z.object({
  /** Median. */
  reprojection_error_px: z.number().nonnegative(),
  is_high: z.boolean(),
  /** While the error is high: the cameras of which a single turn would explain it, the likeliest first. */
  nudges: z.array(CameraNudgeSchema),
});
export type CalibrationCheck = z.infer<typeof CalibrationCheckSchema>;

export const FrameMessageSchema = z.object({
  kind: z.literal("frame"),
  ...ENVELOPE,
  frame_number: z.number().int(),
  model_sequence: z.number().int(),
  convention: CoordinateConventionSchema,
  cameras: z.array(CalibratedCameraSchema),
  models: z.array(ModelDefinitionSchema),
  instances: z.array(ModelInstanceSchema),
  trackers: z.array(TrackerObservationSchema),
  // Opaque multi-camera JPEG blob (the SkellyCam frontend payload). Absent on
  // an image-less frame.
  image: z.instanceof(Uint8Array).optional(),
  diagnostics: PipelineDiagnosticsSchema.optional(),
  calibration_capture: CalibrationCaptureSchema.optional(),
  /** Absent until enough was seen of the calibration that `cameras` comes from. */
  calibration_check: CalibrationCheckSchema.optional(),
});
export type FrameMessage = z.infer<typeof FrameMessageSchema>;

// ── Append / telemetry kinds ────────────────────────────────────────────

export const LogMessageSchema = z.object({
  kind: z.literal("log"),
  ...ENVELOPE,
  record: WireLogRecordSchema,
});

export const DetailedFramerateSchema = z.object({
  mean_frame_duration_ms: z.number(),
  mean_frames_per_second: z.number(),
  frame_duration_max: z.number(),
  frame_duration_min: z.number(),
  frame_duration_mean: z.number(),
  frame_duration_stddev: z.number(),
  frame_duration_median: z.number(),
  frame_duration_coefficient_of_variation: z.number(),
  calculation_window_size: z.number(),
  framerate_source: z.string(),
});

export const FramerateMessageSchema = z.object({
  kind: z.literal("framerate"),
  ...ENVELOPE,
  camera_group_id: z.string(),
  backend_framerate: DetailedFramerateSchema,
  frontend_framerate: DetailedFramerateSchema,
});

export const AppStateMessageSchema = z.object({
  kind: z.literal("app_state"),
  ...ENVELOPE,
  server_pid: z.number().int(),
  mediapipe_unavailable_reason: z.string().nullable().optional(),
  state: z.object({
    camera_groups: z.record(
      z.string(),
      z.object({
        backend: z.enum(['python', 'rust']).optional(),
        id: z.string(),
        configs: z.record(z.string(), z.unknown()),
        cameras: z.record(z.string(), z.unknown()),
        alive: z.boolean(),
        recording_in_progress: z.boolean(),
        paused: z.boolean(),
      }),
    ),
    realtime_pipelines: z.array(
      z.object({
        id: z.string(),
        camera_group_id: z.string(),
        camera_ids: z.array(z.string()),
        alive: z.boolean(),
        /** Only the calibration board is tracked, whatever the settings say. */
        board_only: z.boolean().default(false),
        /** The user has set the ground plane for the next calibration. */
        ground_plane_set: z.boolean().default(false),
      }),
    ),
    /** A recording that ends in more than a set of videos. `started_at` is in unix seconds, by the server's clock. */
    capture: z.object({
      kind: z.string(),
      recording_name: z.string(),
      recording_path: z.string(),
      started_at: z.number(),
    }).nullish(),
  }),
});

const GraphContractSchema = z.object({kind:z.string(), data_granularity:z.enum(['recording','camera_frame','group_frame']), namespace:z.string().nullable(), reference_frame:z.string().nullable(), units:z.string().nullable()});
const GraphPortSchema = z.object({name:z.string(),contract:GraphContractSchema});
export const ProcessingPlanSchema = z.object({
  plan_id:z.string(), recording_path:z.string(), configuration:z.record(z.string(),z.unknown()),
  read_paths:z.record(z.string(),z.array(z.string())), topological_order:z.array(z.string()),
  graph:z.object({
    nodes:z.array(z.object({id:z.string(),operation:z.string(),execution_resource:z.string(),stage:z.string().nullable(),
      effects:z.array(z.enum(['read_record','read_live','write_disk','display'])),inputs:z.array(GraphPortSchema),outputs:z.array(GraphPortSchema)})),
    edges:z.array(z.object({source:z.object({node:z.string(),port:z.string()}),target:z.object({node:z.string(),port:z.string()}),
      binding:z.enum(['same_key','broadcast','all_cameras','collect'])})),
  }),
});
export type ProcessingPlan = z.infer<typeof ProcessingPlanSchema>;

export const TaskOperationItemSchema = z.object({
  label: z.string().min(1), completed: z.number().int().nonnegative(), total: z.number().int().nonnegative(), unit: z.string().min(1),
}).refine(item => item.completed <= item.total, {message: 'Completed work cannot exceed total work'});
export type TaskOperationItem = z.infer<typeof TaskOperationItemSchema>;

/** A number that shows how well an operation is getting on, from its start until now. */
export const TaskMeasureSchema = z.object({label: z.string().min(1), unit: z.string(), values: z.array(z.number()).min(1)});
export type TaskMeasure = z.infer<typeof TaskMeasureSchema>;

export const TaskOperationSchema = z.object({
  operation_id: z.string().min(1), label: z.string().min(1),
  stage:z.string().nullable().optional(), effects:z.array(z.enum(["read_record","read_live","write_disk","display"])).optional(),
  dependencies:z.array(z.string()).optional(), waiting_for:z.array(z.string()).optional(),
  files_read:z.array(z.string()).optional(), files_written:z.array(z.string()).optional(),
  status: z.enum(['waiting', 'running', 'complete', 'failed', 'cancelled']),
  progress_fraction: z.number().min(0).max(1).nullable(), detail: z.string(),
  completed: z.number().int().nonnegative().nullable(), total: z.number().int().nonnegative().nullable(),
  unit: z.string().nullable(),
  items: z.array(TaskOperationItemSchema),
  measure: TaskMeasureSchema.nullable().default(null),
  elapsed_seconds: z.number().nonnegative().nullable().default(null),
  seconds_per_motion_frame: z.number().nonnegative().nullable().default(null),
});
export type TaskOperation = z.infer<typeof TaskOperationSchema>;

const TaskProgressSchema = z.object({
  phase: z.string().min(1), progress_fraction: z.number().min(0).max(1).nullable(), detail: z.string(),
});
export const TaskTimingSchema = z.object({
  elapsed_seconds: z.number().nonnegative(),
  motion_frame_count: z.number().int().nonnegative().nullable(),
  seconds_per_motion_frame: z.number().nonnegative().nullable(),
});
export type TaskTiming = z.infer<typeof TaskTimingSchema>;

export const TaskRegistrySnapshotSchema = z.object({
  server_instance_id: z.string().uuid(), revision: z.number().int().nonnegative(),
  recording_owners: z.array(z.object({task_id: z.string(), recording: z.object({
    base_directory: z.string(), recording_name: z.string(), full_path: z.string(),
  })})),
  tasks: z.array(z.object({
    task_id: z.string().min(1), revision: z.number().int().positive(),
    task_type: z.enum(['calibration', 'mocap', 'export', 'sync', 'realtime_startup']),
    recording: z.object({base_directory: z.string(), recording_name: z.string(), full_path: z.string()}).nullable(),
    status: z.enum(['queued', 'running', 'complete', 'failed', 'cancelled']), progress: TaskProgressSchema,
    source_run_id: z.number().int().nullable().optional(), source_revision: z.string().nullable().optional(),
    cancellation_requested: z.boolean().optional(), error: z.string().nullable().optional(),
    result: z.record(z.string(), z.unknown()).nullable().optional(),
    operations: z.array(TaskOperationSchema).default([]),
    plan:ProcessingPlanSchema.nullable().optional(),
    timing: TaskTimingSchema.nullable().default(null),
    cameras: z.array(z.object({node_id: z.string(), camera_id: z.string(), progress: TaskProgressSchema})),
    created_at: z.string().datetime({offset: true}), updated_at: z.string().datetime({offset: true}),
  })),
});
export type TaskRegistrySnapshot = z.infer<typeof TaskRegistrySnapshotSchema>;
export const ProgressMessageSchema = z.object({kind: z.literal('progress'), ...ENVELOPE, snapshot: TaskRegistrySnapshotSchema});
export type CoordinateConvention = z.infer<typeof CoordinateConventionSchema>;
export type CameraIntrinsics = z.infer<typeof CameraIntrinsicsSchema>;
export type CameraExtrinsics = z.infer<typeof CameraExtrinsicsSchema>;
export type CalibratedCamera = z.infer<typeof CalibratedCameraSchema>;
export type LogMessage = z.infer<typeof LogMessageSchema>;
export type DetailedFramerate = z.infer<typeof DetailedFramerateSchema>;
export type FramerateMessage = z.infer<typeof FramerateMessageSchema>;
export type AppStateMessage = z.infer<typeof AppStateMessageSchema>;
export type ProgressMessage = z.infer<typeof ProgressMessageSchema>;

// ── The union ───────────────────────────────────────────────────────────

export const MessageSchema = z.discriminatedUnion("kind", [
  FrameMessageSchema,
  LogMessageSchema,
  FramerateMessageSchema,
  AppStateMessageSchema,
  ProgressMessageSchema,
]);
export type Message = z.infer<typeof MessageSchema>;
export type MessageKind = Message["kind"];

// Derived from the union itself — the literals live exactly once, in the schemas.
export const KNOWN_KINDS = MessageSchema.options.map(
  (option) => option.shape.kind.value,
) as readonly MessageKind[];

export const CURRENT_VERSION = 0;

/**
 * Validate a decoded CBOR value against the union.
 * Returns null for an unknown kind or an unsupported version (fail soft — the
 * caller logs once and skips). Throws for a KNOWN kind at the current version
 * with a malformed body (fail loud — that is a defect, never silently dropped).
 */
export function parseMessage(raw: unknown): Message | null {
  if (raw === null || typeof raw !== "object") return null;
  const { kind, version } = raw as { kind?: unknown; version?: unknown };
  if (typeof kind !== "string") return null;
  if (!(KNOWN_KINDS as readonly string[]).includes(kind)) return null;
  if (typeof version !== "number" || version !== CURRENT_VERSION) return null;
  return MessageSchema.parse(raw);
}
