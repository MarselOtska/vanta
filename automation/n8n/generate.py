"""Writes the eight workflow files. They differ only in event type and steps, so the shape is defined once.

The rules live in the API (services/inspection-api/Workflows.cs). n8n checks the event, answers it, then calls the steps in order.
"""

import json
import pathlib

WORKFLOWS = {
    "01-inspection-received": ("inspection.received", ["validate", "check-duplicate", "load-asset"]),
    "02-anomaly-review": ("review.requested", ["notify-reviewers"]),
    "03-supervisor-approval": ("inspection.approved", ["verify-reviewer", "request-work-order"]),
    "04-work-order": ("work-order.requested", ["create-work-order", "notify-technicians"]),
    "05-daily-report": ("report.daily", ["compile", "notify"]),
    "06-model-monitoring": ("model.check", ["measure"]),
    "07-offline-sync": ("offline.synced", ["check-timestamps", "detect-conflicts"]),
    "08-error-recovery": ("workflow.failed", ["queue-for-review"]),
}
CREDENTIAL = {"httpHeaderAuth": {"id": "vantaWorkflowKey", "name": "VANTA workflow key"}}
UUID = "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"


def workflow(name: str, event: str, steps: list[str]) -> dict:
    def node(label, kind, version, x, parameters, y=0, **extra):
        return {"id": f"{name}-{label}".lower().replace(" ", "-"), "name": label, "type": f"n8n-nodes-base.{kind}",
                "typeVersion": version, "position": [x, y], "parameters": parameters, **extra}

    def condition(key, left, operation, right):
        return {"id": key, "leftValue": left, "rightValue": right, "operator": {"type": "string", "operation": operation}}

    nodes = [
        node("Event", "webhook", 2, 0, {"httpMethod": "POST", "path": f"vanta-{name}", "authentication": "headerAuth",
             "responseMode": "responseNode", "options": {}}, webhookId=f"vanta-{name}", credentials=CREDENTIAL),
        node("Event is valid", "if", 2.2, 220, {"options": {}, "conditions": {
            "combinator": "and",
            "options": {"caseSensitive": True, "leftValue": "", "typeValidation": "strict", "version": 2},
            "conditions": [condition("type", "={{ $json.body.type }}", "equals", event),
                           condition("run", "={{ $json.body.runId }}", "regex", UUID)]}}),
        node("Accept", "respondToWebhook", 1.1, 440, {"respondWith": "json",
             "responseBody": "={{ JSON.stringify({ executionId: $execution.id }) }}", "options": {"responseCode": 202}}),
        node("Refuse", "respondToWebhook", 1.1, 440, {"respondWith": "json",
             "responseBody": "{\"error\":\"unexpected event\"}", "options": {"responseCode": 400}}, y=200),
    ]
    for i, step in enumerate(steps):
        nodes.append(node(step, "httpRequest", 4.2, 660 + 220 * i, {
            "method": "POST", "authentication": "genericCredentialType", "genericAuthType": "httpHeaderAuth",
            "url": "=http://host.docker.internal:5180/api/workflow/runs/{{ $(\"Event\").item.json.body.runId }}/steps/" + step,
            "options": {"timeout": 10000}}, credentials=CREDENTIAL, retryOnFail=True, maxTries=3, waitBetweenTries=2000))

    def to(*targets):
        return [[{"node": t, "type": "main", "index": 0}] for t in targets]

    chain = ["Accept", *steps]
    connections = {"Event": {"main": to("Event is valid")}, "Event is valid": {"main": to("Accept", "Refuse")}}
    connections |= {a: {"main": to(b)} for a, b in zip(chain, chain[1:])}
    return {"id": f"vanta{name[:2]}", "name": f"VANTA {name}", "active": True, "nodes": nodes, "connections": connections,
            "settings": {"executionOrder": "v1", "executionTimeout": 50}, "pinData": {}}


if __name__ == "__main__":
    folder = pathlib.Path(__file__).parent / "workflows"
    folder.mkdir(exist_ok=True)
    for name, (event, steps) in WORKFLOWS.items():
        (folder / f"{name}.json").write_text(json.dumps(workflow(name, event, steps), indent=2) + "\n")
