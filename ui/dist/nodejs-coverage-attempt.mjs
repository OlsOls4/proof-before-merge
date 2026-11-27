export default {
  "prior": {
    "id": 45976976556,
    "workflow_id": 3010817,
    "run_attempt": 1,
    "head_sha": "064d7e5d3d02d3571f0bccab4b0912a7af284351",
    "repository": {
      "id": 27193779
    },
    "status": "completed",
    "run_started_at": "2026-11-27T09:49:56Z"
  },
  "later": {
    "id": 45976976556,
    "workflow_id": 3010817,
    "run_attempt": 2,
    "head_sha": "064d7e5d3d02d3571f0bccab4b0912a7af284351",
    "repository": {
      "id": 27193779
    },
    "status": "completed",
    "run_started_at": "2026-11-27T09:52:22Z"
  },
  "priorJobs": [
    {
      "total_count": 0,
      "jobs": []
    }
  ],
  "laterJobs": [
    {
      "total_count": 1,
      "jobs": [
        {
          "id": 140432199240,
          "run_id": 45976976556,
          "run_attempt": 2,
          "head_sha": "064d7e5d3d02d3571f0bccab4b0912a7af284351",
          "name": "coverage-linux",
          "status": "completed",
          "conclusion": "success",
          "started_at": "2026-11-27T09:52:29Z",
          "completed_at": "2026-11-27T11:23:45Z"
        }
      ]
    }
  ],
  "jobName": "coverage-linux"
};
