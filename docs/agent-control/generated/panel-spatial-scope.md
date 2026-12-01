<!-- Generated from the Agent Control schema builders by src/agentControl/publicSurfaceDocs.test.js.
     Do not edit by hand; run `npm run docs:agent-control` after changing the public surface. -->

# Spatial Scope — Public Controls

Module id `spatial-scope`. Rendered against panel-control defaults and the assumed stereo
topology PLVS reports before a device is known; channel choices widen with the real topology.

## Defaults

```json
{
  "view": "layered",
  "threeD": {
    "azimuthDeg": 16.04281826366305,
    "elevationDeg": 29.79380534680281
  },
  "frequencyBands": false,
  "energyCenters": false
}
```

## Fields

| Field | Type | Unit | Default | Allowed | In the default state |
| --- | --- | --- | --- | --- | --- |
| `view` | string | - | `"layered"` | "layered", "spatial" | active |
| `threeD` | object | - | - | - | inactive (layeredView) |
| `threeD.azimuthDeg` | number | deg | `16.04281826366305` | 0 to <360 | inactive (layeredView) |
| `threeD.elevationDeg` | number | deg | `29.79380534680281` | 6.875493541569878 to 90 | inactive (layeredView) |
| `frequencyBands` | boolean | - | `false` | - | active |
| `energyCenters` | boolean | - | `false` | - | active |

The last column is this field's availability while every control sits at its default. A field
reported inactive still accepts a patch; the result carries a `currentlyInactive` warning.
