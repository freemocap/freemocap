"""Publish posthoc observations with SkellyCam timing into the canonical store."""

from freemocap.core.reconstruction.recording_timing import RecordingGroupTiming
from skellyforge.core.data_tensors.sample_timing import SampleTiming
from skellyforge.core.data_tensors.layout_definitions import SourceIdentity
from collections.abc import Iterator
from dataclasses import replace
from freemocap.core.pipeline.posthoc.execution_inputs import CameraExecutionInputs
from freemocap.core.recording.sample_encoding.channel_series import SeriesSampling
from freemocap.core.recording.sample_encoding.diagnostic_samples import reprojection_series
from freemocap.core.recording.sample_encoding.reconstruction_samples import model_source_name
from pathlib import Path
from freemocap.core.recording.result_processing.reconstruction_completion import (
    reconstruction_checkpoints,
)

import pyarrow as pa
from freemocap.core.recording.data_descriptors.stage_provenance import stage_provenance, set_stage_provenance
from freemocap.core.recording.result_processing.observation_provenance import observation_provenance
from freemocap.core.recording.result_processing.observation_inputs import (
    ObservationRecordingRequest,
    CameraRecordingDefinition,
    ImageReference,
    CameraObservationChannels,
    GroupTimingDefinition,
    TimingSampleName,
    create_timing_channel,
)




from freemocap.core.pipeline.posthoc.processing_request import (
    ProcessingRequest,
    ProcessingStage,
)
from freemocap.core.pipeline.posthoc.stage_execution_plan import (
    build_execution_plan,
    retained_run,
)

from freemocap.core.recording.sample_encoding.observation_samples import (
    TimedObservation,
    box_batches,
    observation_batches,
    timing_series_batches,
    box_series_batches,
)
from freemocap.core.tracking.observation_series import ObservationFrames, RecordingObservationSeries
from freemocap.core.recording.parquet_storage.checkpoint_publication import publish_checkpoint
from freemocap.core.recording.data_descriptors.recording_descriptor import (
    Channel,
    RecordingMetadata,
    RunDescriptor,
    SensorGroup,
    SourceKind,
)
from freemocap.core.recording.parquet_storage.parquet_reader import (
    read_metadata,
)
from freemocap.core.recording.parquet_storage.parquet_writer import (
    publish_recording,
    recording_write_lock,
)
from freemocap.system.recording_structure.recording_structure import RecordingStructure


def publish_posthoc_observations(
    request: ObservationRecordingRequest,
) -> RecordingMetadata:
    """Save regenerated products and invalidate their downstream destination results.

    Input videos are already synchronized; an absent timing sidecar uses video frame zero
    as time zero. Per-camera recorded offsets are preserved. Other runs/groups survive.
    Numerical completion records are published atomically with their validated output rows.
    """
    session = request.run_session
    target_run_id = session.target_run_id if session else request.base_run_id
    frame_numbers = request.group.frame_numbers
    resolved_timing = request.resolved_timing or RecordingGroupTiming.resolve(
        recording_folder=Path(request.recording.full_recording_path),
        videos=request.group.videos, frame_numbers=frame_numbers,
    )
    channels: list[Channel] = []
    sources = {request.tracker.name: request.tracker.to_source()}
    if request.detector is not None:
        sources[request.detector.name] = request.detector.to_source()
    references: dict[str, dict[str, object]] = {}
    camera_times: dict[str, tuple[float, ...]] = {}
    camera_channels: dict[str, CameraObservationChannels] = {}
    for source_index, (camera, video) in enumerate(request.group.videos.items()):
        timeline = resolved_timing.cameras[camera]
        camera_times[camera] = timeline.timestamps_s
        camera_definition = CameraRecordingDefinition(
            camera_id=camera,
            video_filename=video.file_path.name,
            timing_method=timeline.method,
            nominal_fps=video.fps,
            inferred_offset_s=0.0,
        )
        image = ImageReference(
            camera_id=camera, width=video.width, height=video.height,
            calibration_camera_id=request.camera_geometry[source_index].id if request.camera_geometry else None,
        )
        sources[camera_definition.source_name] = camera_definition.to_source()
        references[image.name] = image.model_dump(mode="json")
        for index, frame in enumerate(request.group.frames):
            if frame[camera].frame_number != frame_numbers[index]:
                raise ValueError("Camera observations disagree on group frame number")
            if frame[camera].image_size != (video.height, video.width):
                raise ValueError(
                    "Observation image coordinates do not match the video dimensions"
                )
        camera_channels[camera] = CameraObservationChannels.create(
            request=request, image=image
        )
        channels.extend(
            channel for channel in (
                camera_channels[camera].overlay,
                camera_channels[camera].capture,
                camera_channels[camera].boxes,
            ) if channel is not None
        )
    synchronized = resolved_timing.synchronized.timestamps_s
    group_method = resolved_timing.synchronized.method
    group_source = f"timing:{request.group.name}"
    sources[group_source] = GroupTimingDefinition(method=group_method).to_source()
    group_channel = create_timing_channel(
        group=request.group.name,
        source=group_source,
        name=TimingSampleName.SYNCHRONIZED,
    )
    channels.append(group_channel)
    diagnostics = tuple(reprojection_series(diagnostics=request.reprojection, sensor_group=request.group.name)) if request.reprojection is not None else ()
    channels.extend(series.channel for series in diagnostics)
    for series in request.spatial_series:
        channels.append(series.definition.to_channel())
        references[series.definition.reference.name] = (
            series.definition.reference.model_dump(mode="json")
        )
    for reconstruction in request.reconstructions:
        if reconstruction.definition.source_name in sources:
            raise ValueError(
                "Reconstruction source collides with another recording source"
            )
        sources[reconstruction.definition.source_name] = (
            reconstruction.definition.to_source()
        )
        references.update(reconstruction.reference_frames())
        channels.extend(reconstruction.channels())
    run = RunDescriptor(
        calibration_updates={request.group.name: request.calibration_update}
            if request.calibration_update is not None else {},
        checkpoints=reconstruction_checkpoints(
            request=request, timestamps_s=synchronized
        ),
        scale_fits=tuple(item.to_scale_fit() for item in request.reconstructions),
        camera_geometry={request.group.name: request.camera_geometry},
        sensor_groups={
            request.group.name: SensorGroup(
                clock_description="recording-relative seconds; timing method declared per source",
                sample_count=len(frame_numbers),
            )
        },
        sources=sources,
        reference_frames=references,
        models={model.model_id: model for model in request.models},
        processing={request.group.name: {
            **({"filtering": request.filtering.model_dump(mode="json")} if request.filtering is not None else {}),
            **({"camera_assignment": request.camera_assignment} if request.camera_assignment is not None else {}),
        }} if request.filtering is not None or request.camera_assignment is not None else {},
        channels=tuple(channels),
    )

    entries = observation_provenance(request=request, run=run, timestamps_s=synchronized)
    if entries:
        run = run.model_copy(update={"processing": set_stage_provenance(run.processing, request.group.name, entries)})

    synchronized_timeline = SampleTiming(
        timeline_id=f"{request.group.name}:synchronized", clock_id=f"{request.group.name}:recording_relative",
        source_identity=SourceIdentity(source_id=group_source, sensor_group=request.group.name),
        sample_ids=frame_numbers, timestamps_s=synchronized,
    )
    synchronized_sampling = SeriesSampling.from_timeline(sample_timing=synchronized_timeline, run_id=target_run_id)

    def batches(*, include_observations: bool = True) -> Iterator[pa.RecordBatch]:
        for series in diagnostics:
            yield from series.batches(synchronized_sampling)
        for reconstruction in request.reconstructions:
            for series in reconstruction.series():
                yield from series.batches(synchronized_sampling)
        for series in request.spatial_series:
            yield from series.batches(synchronized_sampling)
        if not include_observations:
            return  # Retained rows are read from the existing recording below.
        for camera in request.group.videos:
            yield from observation_batches(
                samples=(
                    TimedObservation(
                        observation=frame[camera], capture_timestamp_s=timestamp
                    )
                    for frame, timestamp in zip(
                        request.group.frames, camera_times[camera], strict=True
                    )
                ),
                channel=camera_channels[camera].overlay,
                run_id=target_run_id,
                batch_size=65536,
            )
            camera_timeline = SampleTiming(
                timeline_id=f"{request.group.name}:{camera}", clock_id=f"camera:{camera}",
                source_identity=SourceIdentity(source_id=camera, sensor_group=request.group.name, camera_id=camera),
                sample_ids=frame_numbers, timestamps_s=camera_times[camera])
            camera_sampling = SeriesSampling.from_timeline(sample_timing=camera_timeline, run_id=target_run_id)
            box_channel = camera_channels[camera].boxes
            if box_channel is not None:
                camera_series = (request.group.frames.camera_series[camera]
                                 if isinstance(request.group.frames, ObservationFrames) else None)
                if isinstance(camera_series, RecordingObservationSeries):
                    yield from box_series_batches(series=camera_series, sampling=camera_sampling, channel=box_channel)
                else:
                    yield from box_batches(
                        samples=(TimedObservation(observation=frame[camera], capture_timestamp_s=timestamp)
                                 for frame, timestamp in zip(request.group.frames, camera_times[camera], strict=True)),
                        channel=box_channel, run_id=target_run_id, batch_size=65536)
            yield from timing_series_batches(sampling=camera_sampling, channel=camera_channels[camera].capture)
        yield from timing_series_batches(sampling=synchronized_sampling, channel=group_channel)

    structure = RecordingStructure(
        base_directory=Path(request.recording.recording_directory),
        recording_name=request.recording.recording_name,
    )
    with recording_write_lock(structure=structure):
        if session:
            session.check(read_metadata(path=structure.data_parquet_path) if structure.data_parquet_path.exists() else None)
        if not structure.data_parquet_path.exists():
            metadata = RecordingMetadata(
                recording_id=structure.recording_name, selected_run_id=target_run_id, runs={target_run_id: run}
            )
            publish_recording(structure=structure, metadata=metadata, batches=batches(), cancelled=request.cancelled)
            return session.accept(metadata) if session else metadata
        metadata = read_metadata(
            path=structure.data_parquet_path
        )
        plan = build_execution_plan(
            inputs={
                request.group.name: CameraExecutionInputs(
                    camera_ids=tuple(request.group.videos),
                    geometry=request.camera_geometry,
                )
            },
            request=ProcessingRequest(
                base_run_id=session.base_run_id if session else request.base_run_id,
                keep=bool(session and session.target_run_id != session.base_run_id),
                sensor_groups=(request.group.name,),
                start_stage=ProcessingStage.TIMING,
                stop_stage=ProcessingStage.OBSERVATIONS,
            ),
            metadata=metadata,
            signatures={request.group.name: {}},
        )
        if request.spatial_series or diagnostics:
            plan = replace(plan, execute=(*plan.execute, ProcessingStage.TRIANGULATION))
        if request.reconstructions:
            plan = replace(
                plan,
                execute=(
                    *plan.execute,
                    ProcessingStage.FILTERING,
                    ProcessingStage.SCALE_FIT,
                    ProcessingStage.RECONSTRUCTION,
                ),
            )
        elif request.filtering is not None:
            plan = replace(plan, execute=(*plan.execute, ProcessingStage.FILTERING))
        if any(item.result.compute_center_of_mass for item in request.reconstructions):
            plan = replace(plan, execute=(*plan.execute, ProcessingStage.BIOMECHANICS))
        if request.reuse_observations:
            plan = replace(plan,
                execute=tuple(stage for stage in plan.execute if stage not in (ProcessingStage.TIMING, ProcessingStage.OBSERVATIONS)),
                invalidate=tuple(stage for stage in plan.invalidate if stage not in (ProcessingStage.TIMING, ProcessingStage.OBSERVATIONS)))
            channels = [channel for channel in channels if channel.stage in plan.execute]
        if session and session.target_run_id != session.base_run_id:
            # The reserved ID may skip an earlier failed attempt's output folder.
            if target_run_id in metadata.runs:
                raise ValueError('The new run ID already exists')
            plan = replace(plan, target_run_id=target_run_id)
        if plan.target_run_id != target_run_id:
            raise ValueError("Processing destination changed before saving")
        retained = retained_run(base=metadata.runs[plan.base_run_id], plan=plan)
        if request.reuse_observations:
            # Reused rows keep the provenance of the detectors and clocks that made them.
            for name, source in retained.sources.items():
                if source.kind in (SourceKind.TRACKER, SourceKind.CAMERA, SourceKind.TIMING):
                    sources[name] = source
        if (
            retained.sensor_groups[request.group.name]
            != run.sensor_groups[request.group.name]
        ):
            raise ValueError(
                "Observation overwrite cannot change the saved sample grid"
            )
        # Reused observations keep the provenance from their actual detector run.
        combined_processing = dict(retained.processing)
        for group, settings in run.processing.items():
            combined_processing[group] = {**combined_processing.get(group, {}), **settings}
        retained_entries = stage_provenance(retained.processing, request.group.name).stages
        if retained_entries or entries:
            combined_processing = set_stage_provenance(combined_processing, request.group.name,
                {**retained_entries, **entries})
        for name, reference in references.items():
            previous = retained.reference_frames.get(name)
            if previous is not None and 'calibration_camera_id' in reference and reference['calibration_camera_id'] is None:
                references[name] = dict(reference, calibration_camera_id=previous.get('calibration_camera_id'))
        # A replaced model must not keep the tracker of an earlier run: a restart matches the model to its points by it.
        used_sources = {channel.source for channel in (*retained.channels, *(item.channel for item in retained.static_channels))}
        used_sources.update(fit.source for fit in retained.scale_fits)
        stale_sources = {model_source_name(model_id) for model_id in run.models} - used_sources
        result = RunDescriptor(
            calibration_updates={
                **retained.calibration_updates,
                **run.calibration_updates,
            },
            scale_fits=(*retained.scale_fits, *run.scale_fits),
            camera_geometry={**retained.camera_geometry,
                **{group: geometry for group, geometry in run.camera_geometry.items() if geometry}},
            sensor_groups=retained.sensor_groups,
            sources={**{name: source for name, source in retained.sources.items() if name not in stale_sources}, **sources},
            reference_frames={**retained.reference_frames, **references},
            models={**retained.models, **run.models},
            processing=combined_processing,
            channels=(*retained.channels, *channels),
            static_channels=retained.static_channels,
            checkpoints=(*retained.checkpoints, *run.checkpoints),
        )
        published = publish_checkpoint(
            structure=structure,
            metadata=metadata,
            plan=plan,
            result=result,
            computed_batches=batches(include_observations=not request.reuse_observations),
            cancelled=request.cancelled,
        )

        return session.accept(published) if session else published
