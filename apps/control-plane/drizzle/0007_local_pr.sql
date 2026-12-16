-- Local demo only. Earlier tasks keep their signed allowCreatePr=false.
UPDATE role_bindings
SET data = data || jsonb_build_object('createPr', jsonb_array_length(data->'repo'->'write') > 0)
WHERE project_id = 'order-center'
  AND actor_id IN ('alice','lin','mira','dave','eve','bob','carol')
  AND NOT (data ? 'createPr');
