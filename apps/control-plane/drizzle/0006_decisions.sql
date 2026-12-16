UPDATE role_bindings SET data = data || '{"decide":["inventory"],"contextRead":["inventory"]}'::jsonb
WHERE project_id='order-center' AND actor_id='dave';
