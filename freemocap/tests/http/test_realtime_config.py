"""Client restoration reads server configuration without updating the pipeline."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from freemocap.api.http.realtime.realtime_router import realtime_router
from freemocap.core.pipeline.realtime.realtime_aggregator_node import RealtimePipelineConfig
from freemocap.core.tasks.mocap.realtime_filtering.realtime_filter_config import RealtimeFilterConfig
from freemocap.core.pipeline.realtime.realtime_pipeline import RealtimePipeline


def test_running_config_is_read_only_and_preserves_explicit_selection() -> None:
    config = RealtimePipelineConfig()
    config.aggregator_config.calibration_toml_path = 'C:/selected.toml'
    board_only = config.model_copy(update={
        'camera_node_config': config.camera_node_config.model_copy(update={'skeleton_tracking_enabled': False})})
    pipeline = SimpleNamespace(alive=True, settings=config, config=board_only, update_config=Mock())
    pipelines = {'live': pipeline}
    application = SimpleNamespace(realtime_pipeline_manager=SimpleNamespace(pipelines=pipelines))
    app = FastAPI()
    app.include_router(realtime_router)
    with patch('freemocap.api.http.realtime.realtime_router.get_freemocap_app', return_value=application):
        with TestClient(app) as client:
            for _ in range(2):
                response = client.get('/realtime/config')
                assert response.status_code == 200
                assert response.json() == config.model_dump(mode='json')
            pipeline.update_config.assert_not_called()
            pipelines.clear()
            assert client.get('/realtime/config').json() is None


@pytest.mark.parametrize('board_only', [False, True])
def test_the_calibration_view_asks_for_the_board_only_and_gets_the_settings_back(board_only: bool) -> None:
    settings = RealtimePipelineConfig()
    pipeline = Mock(spec=RealtimePipeline, id='live', settings=settings, camera_group=Mock(id='cameras'))
    pipeline.camera_group.id = 'cameras'
    application = SimpleNamespace(
        camera_group_manager=SimpleNamespace(camera_groups={'cameras': SimpleNamespace(configs={'0': Mock()})}),
        create_or_update_realtime_pipeline=AsyncMock(return_value=pipeline))
    app = FastAPI()
    app.include_router(realtime_router)
    body = {'realtimeConfig': {}, **({'boardOnly': True} if board_only else {})}
    with patch('freemocap.api.http.realtime.realtime_router.get_freemocap_app', return_value=application), \
         patch('freemocap.api.http.realtime.realtime_router.logger', Mock()), TestClient(app) as client:
        response = client.post('/realtime/apply', json=body)
    assert response.status_code == 200, response.text
    assert response.json()['resolved_config']['camera_node_config']['skeleton_tracking_enabled']
    assert application.create_or_update_realtime_pipeline.await_args.kwargs['board_only'] is board_only


def test_temporal_updates_validate_values_and_report_worker_applied_settings() -> None:
    original = RealtimePipelineConfig()
    pipeline = Mock(spec=RealtimePipeline, alive=True, settings=original,
        applied_filter_config=original.aggregator_config.realtime_filter_config)
    pipeline.update_config = Mock(side_effect=lambda config: setattr(pipeline, 'settings', config))
    pipelines = {'live': pipeline}
    application = SimpleNamespace(realtime_pipeline_manager=SimpleNamespace(pipelines=pipelines))
    app = FastAPI()
    app.include_router(realtime_router)
    updated = RealtimeFilterConfig(gap_duration_s=0.5, prediction_duration_s=0.12).model_dump(mode='json')
    with patch('freemocap.api.http.realtime.realtime_router.get_freemocap_app', return_value=application):
        with TestClient(app) as client:
            initial = client.get('/realtime/filter-config').json()
            assert initial['defaults'] == RealtimeFilterConfig().model_dump(mode='json')
            response = client.put('/realtime/filter-config', json=updated)
            assert response.status_code == 200
            assert response.json()['requested'] == updated
            assert response.json()['applied'] == initial['applied']  # command is not an acknowledgement
            assert pipeline.settings.camera_node_config == original.camera_node_config
            assert pipeline.settings.aggregator_config.calibration_toml_path == original.aggregator_config.calibration_toml_path
            assert original.aggregator_config.realtime_filter_config.gap_duration_s == 0.3
            pipeline.applied_filter_config = pipeline.settings.aggregator_config.realtime_filter_config
            assert client.get('/realtime/filter-config').json()['applied'] == updated
            assert client.put('/realtime/filter-config', json={**updated, 'gap_duration_s': -0.1}).status_code == 422
            assert client.put('/realtime/filter-config', json={**updated, 'max_prediction_frames': 15}).status_code == 422
            pipeline.update_config.assert_called_once()
            pipelines.clear()
            assert client.get('/realtime/filter-config').json()['applied'] is None
            assert client.put('/realtime/filter-config', json=updated).status_code == 409


def test_removed_filter_settings_are_rejected_at_request_boundary() -> None:
    app = FastAPI()
    app.include_router(realtime_router)
    with TestClient(app) as client:
        response = client.post('/realtime/apply', json={'realtimeConfig': {
            'aggregator_config': {'filter_enabled': True},
        }})
        assert response.status_code == 422
        response = client.post('/realtime/apply', json={'realtimeConfig': {
            'camera_node_config': {'enable_keypoint_filter': True},
        }})
        assert response.status_code == 422
