\set ON_ERROR_STOP on

SELECT
  execution.id,
  length(execution_data.data) AS saved_bytes,
  position('429' IN lower(execution_data.data)) > 0 AS has_429,
  position('quota' IN lower(execution_data.data)) > 0 AS has_quota,
  position('resource_exhausted' IN lower(execution_data.data)) > 0
    AS has_resource_exhausted,
  position('too many' IN lower(execution_data.data)) > 0 AS has_too_many,
  position('timeout' IN lower(execution_data.data)) > 0 AS has_timeout,
  position('gemini' IN lower(execution_data.data)) > 0 AS has_gemini,
  position('task runner' IN lower(execution_data.data)) > 0 AS has_task_runner,
  position('econn' IN lower(execution_data.data)) > 0 AS has_econn,
  position('socket hang up' IN lower(execution_data.data)) > 0
    AS has_socket_hang_up,
  position('401' IN lower(execution_data.data)) > 0 AS has_401,
  position('403' IN lower(execution_data.data)) > 0 AS has_403
FROM execution_entity AS execution
JOIN execution_data
  ON execution_data."executionId" = execution.id
WHERE execution.id = :'execution_id'::integer;
