UPDATE role_bindings SET data = data || '{"testEvidence":true}'::jsonb
WHERE project_id='order-center' AND actor_id='carol';
