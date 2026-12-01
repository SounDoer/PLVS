<!-- Generated from the Agent Control schema builders by src/agentControl/publicSurfaceDocs.test.js.
     Do not edit by hand; run `npm run docs:agent-control` after changing the public surface. -->

# Spatial Scope — Public Controls

Module id `spatial-scope`. Rendered against panel-control defaults and the assumed stereo
topology PLVS reports before a device is known; channel choices widen with the real topology.

## Defaults

```json
{
  "view": "layered",
  "frequencyBands": false,
  "energyCenters": false
}
```

## Fields

| Field | Type | Unit | Default | Allowed | In the default state |
| --- | --- | --- | --- | --- | --- |
| `view` | string | - | `"layered"` | "layered", "spatial" | active |
| `frequencyBands` | boolean | - | `false` | - | active |
| `energyCenters` | boolean | - | `false` | - | active |

The last column is this field's availability while every control sits at its default. A field
reported inactive still accepts a patch; the result carries a `currentlyInactive` warning.
