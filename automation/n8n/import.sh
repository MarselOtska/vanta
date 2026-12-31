#!/bin/sh
# Imports the workflows and the shared key into the local n8n container, then restarts it so the webhooks register.
# VANTA_WORKFLOW_KEY must equal the Workflow:Key setting of the API. VANTA_API_URL is the API as seen from the container.
set -eu
cd "$(dirname "$0")"
key=${VANTA_WORKFLOW_KEY:-local-development-workflow-key}
api=${VANTA_API_URL:-http://host.docker.internal:5180}
compose="docker compose -f ../../infrastructure/docker/compose.yml --profile n8n"

$compose up -d --wait n8n
$compose exec -T n8n sh -c "rm -rf /tmp/vanta && mkdir -p /tmp/vanta"
for file in workflows/*.json; do
  sed "s|http://host.docker.internal:5180|$api|" "$file" | $compose exec -T n8n sh -c "cat > /tmp/vanta/$(basename "$file")"
done
# Through stdin, so the key never appears in a process list or a file on this machine.
printf "[{\"id\":\"vantaWorkflowKey\",\"name\":\"VANTA workflow key\",\"type\":\"httpHeaderAuth\",\"data\":{\"name\":\"X-Vanta-Workflow-Key\",\"value\":\"%s\"}}]" "$key" |
  $compose exec -T n8n sh -c "umask 077; cat > /tmp/key.json; n8n import:credentials --input=/tmp/key.json; status=\$?; rm /tmp/key.json; exit \$status"
$compose exec -T n8n n8n import:workflow --separate --input=/tmp/vanta
for id in 01 02 03 04 05 06 07 08; do $compose exec -T n8n n8n publish:workflow --id="vanta$id"; done
$compose restart n8n
$compose up -d --wait n8n
echo "n8n is ready on http://127.0.0.1:5679. Start the API with Workflow__Url=http://127.0.0.1:5679/webhook/"
