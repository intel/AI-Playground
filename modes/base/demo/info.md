This folder holds the shared assets of Shared Use (Demo) Mode: the images a demo profile can
preload. Shared Use Mode is turned on with `isDemoModeEnabled: true` in `settings.json` (or the
HKLM policy) and configured in the setup wizard's Shared Use page.

There are no demo preset copies any more. Shared Use Mode runs the normal catalog through a
runtime content policy, enforced in the main process:

- While the safety checker is locked (`demoModeSafetyLocked`), every ComfyUI preset runs with its
  `SafetyCheckerStrength` node set to `demoModeSafetyStrength`, and presets or variants without
  that node are hidden and refused.
- `demoModePreviewDisabled` turns live previews off; `demoModeDisabledPresets` hides presets by
  name (Trade-show leaves it `null`, which means its curated list).
- Small per-preset tweaks for a guided demo, such as locking a preloaded input image, go in the
  profile's `presetOverrides` (below). They apply only while `demoModeGuidance` is on.

## `_profile.json` — Demo Profile Descriptor

Each demo presets folder can contain a `_profile.json` file that configures the demo
mode identity for that product variant (trade show, essentials, etc.).

If `_profile.json` is missing, the app falls back to hardcoded defaults built into the
source code. Existing deployments without the file continue to work identically.

### Fields

| Field                      | Type           | Required | Description                                                                                                                                                                                  |
| -------------------------- | -------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaults.chatPreset`      | string         | yes      | Preset name to select for chat mode                                                                                                                                                          |
| `defaults.chatModel`       | string         | yes      | Model ID to select for chat (e.g. GGUF path)                                                                                                                                                 |
| `defaults.imageGenPreset`  | string         | no       | Preset name for image generation mode                                                                                                                                                        |
| `defaults.imageEditPreset` | string         | no       | Preset name for image editing mode                                                                                                                                                           |
| `inputImage`               | string \| null | no       | Filename of an image in this folder to preload for image editing. Electron reads the file and embeds it as a `data:image/*;base64,...` URI. Set to `null` or omit if not needed.             |
| `samplePrompts`            | array          | no       | Sample prompts shown in the prompt area. Each entry has `title`, `description`, `prompt`, and `mode` (`chat`, `imageGen`, `imageEdit`, or `video`).                                          |
| `enabledModes`             | array          | no       | Which modes are active: `["chat", "imageGen", "imageEdit", "video"]`. Tour steps and notification dots for disabled modes are hidden. Defaults to all four modes.                            |
| `notificationDotButtons`   | array          | no       | Button IDs that show notification dots on first visit. Defaults to an empty array (falls back to hardcoded list).                                                                            |
| `presetOverrides`          | object         | no       | Per preset name, per setting label: `defaultValue`, `modifiable` and/or `displayed` to apply while guidance is on, e.g. `{"Inpaint": {"settings": {"Input Image": {"modifiable": false}}}}`. |

### Creating a new profile for a different product variant

1. Create `modes/<mode>/demo/_profile.json` with the fields above, referencing only the
   presets and modes that apply to your variant
2. If your variant uses an input image, place it in that folder (or in this one) and reference
   it by filename in `inputImage`
3. Which presets exist comes from the mode's catalog and the Shared Use content policy, not
   from this folder

Example for a chat-only "essentials" variant:

```json
{
  "defaults": {
    "chatPreset": "Basic",
    "chatModel": "unsloth/SmolLM2-1.7B-Instruct-GGUF/SmolLM2-1.7B-Instruct-Q5_K_S.gguf"
  },
  "inputImage": null,
  "samplePrompts": [
    {
      "title": "Chat Example",
      "description": "Ask anything:",
      "prompt": "What is machine learning?",
      "mode": "chat"
    }
  ],
  "enabledModes": ["chat"],
  "notificationDotButtons": [
    "mode-button-chat",
    "app-settings-button",
    "plus-icon"
  ]
}
```
