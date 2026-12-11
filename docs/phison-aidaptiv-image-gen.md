# Image generation with Phison Pascari aiDAPTIV

AI Playground can generate images through the Phison sd-server (stable-diffusion.cpp) with
Phison Pascari aiDAPTIV. The server streams the model weights from the Phison AI SSD instead of
holding the whole model in memory.

This guide covers installing the component, generating an image with the
**Pro 2 Image (aiDAPTIV)** preset, letting the chat assistant use the preset as a tool, and using the node in your own ComfyUI
workflow.

## Requirements

- Windows 11
- An Intel Arc GPU with a current Intel graphics driver
- A Phison Pascari AI SSD
- Administrator approval once during installation (a Windows UAC prompt)

## 1. Install the component

1. Open the setup page (the **Settings** button in the title bar).
2. When a Phison AI SSD is detected, the component list shows two rows with the PASCARI mark:
   **Llama.cpp with Phison Pascari aiDAPTIV** (chat) and
   **sd.cpp with Phison Pascari aiDAPTIV** (image generation). The two are independent.
3. Switch on **sd.cpp with Phison Pascari aiDAPTIV**, and **ComfyUI** as well: the preset runs as
   a ComfyUI workflow.
4. Click the install button (**Install & Continue**) and approve the UAC prompt. AI Playground downloads the sd-server package,
   verifies it and registers its service.

When the installation is done the row shows the installed package and version.

![Setup page: the ComfyUI row and the two Phison Pascari aiDAPTIV rows, switched on](phison-aidaptiv-image-gen/setup-components.png)

## 2. When the preset is available

**Pro 2 Image (aiDAPTIV)** is shown only when all of these hold:

- a Phison AI SSD is detected,
- **sd.cpp with Phison Pascari aiDAPTIV** is installed, and
- its row is switched on in the setup page.

Otherwise the preset is hidden: in the Image Gen preset list, in the assistant's tools and in the
Home Agent image picker. Switching the row back on brings it back.

## 3. Generate an image

1. Switch to **Image Gen**, hover the button to open the preset list, and pick
   **Pro 2 Image (aiDAPTIV)**.

   ![Image Gen preset list with Pro 2 Image (aiDAPTIV) selected](phison-aidaptiv-image-gen/image-gen-preset.png)

2. Open **Image Gen Settings** to choose the device, the size and the number of steps. The
   defaults are 1024×1024 and 9 steps.

   ![Image Gen Settings of Pro 2 Image (aiDAPTIV)](phison-aidaptiv-image-gen/image-gen-settings.png)

3. Enter a prompt and press the arrow button. The first time, AI Playground asks before it
   downloads the models (Z-Image-Turbo, its text encoder and VAE, and the safety checker).
4. On first use the sd-server copies the weights to the AI SSD, which takes a few minutes and
   about 13 GB there. Later runs start from that copy.
5. The image appears above the prompt box and is saved to the AI Playground media folder.

   ![An image generated with Pro 2 Image (aiDAPTIV)](phison-aidaptiv-image-gen/image-gen-result.png)

## 4. Let the assistant use the preset

The chat assistant can call the preset as a tool, like the other image presets.

1. Switch to **Chat** and pick a preset with tools, such as **Assistant**. The chat model has to
   support tool calling.
2. Open **Chat Settings**. Under **Built-in tools**, switch on **Generate media** and expand it:
   **Pro 2 Image (aiDAPTIV)** is listed under _Text to image_. Each workflow has its own switch,
   and the radio button on the right picks the default workflow the assistant uses.

   ![Built-in tools: Generate media lists Pro 2 Image (aiDAPTIV), here chosen as the default](phison-aidaptiv-image-gen/agent-builtin-tools.png)

3. Ask for an image in the chat. With **Pro 2 Image (aiDAPTIV)** as the default the assistant uses
   it on its own; otherwise name the workflow in your request. The answer shows which workflow
   produced the image.

   ![The assistant generated an image with Pro 2 Image (aiDAPTIV)](phison-aidaptiv-image-gen/agent-generate.png)

If you change the default workflow, start a new conversation so the assistant picks it up.

The Home Agent image picker lists **Pro 2 Image (aiDAPTIV)** under the same conditions.

## 5. Use the node in your own ComfyUI workflow

The preset is a ComfyUI workflow built around one custom node, **Phison sd-server Image
(aiDAPTIV)**. It is installed with ComfyUI, so you can add it to your own workflows.

1. In **Image Gen Settings**, click **Open ComfyUI**.
2. Double-click an empty spot in the editor, search for **Phison**, and add
   **Phison sd-server Image (aiDAPTIV)** (category `AIPG/remote`).
3. Connect its `IMAGE` output to the rest of your workflow, for example a Save Image node.
4. Set `base_url` to the address of a running sd-server and queue the workflow.

| Input             | Meaning                                                 |
| ----------------- | ------------------------------------------------------- |
| `base_url`        | Address of the sd-server, e.g. `http://127.0.0.1:46050` |
| `text`            | Prompt                                                  |
| `seed`            | Seed                                                    |
| `steps`           | Number of steps (default 9)                             |
| `width`, `height` | Output size (default 1024×1024)                         |

![The Phison sd-server Image (aiDAPTIV) node connected to a Save Image node](phison-aidaptiv-image-gen/comfyui-node.png)

The node only sends requests to the sd-server; it does not start it. AI Playground starts the
sd-server while **Pro 2 Image (aiDAPTIV)** generates, on a port between 46000 and 46999, and stops
it when the GPU goes back to a chat model. To use the node on its own, start the sd-server
yourself with the arguments from the `Starting sd-server:` line in the AI Playground log, change
only the port, and put that port in `base_url`. If nothing is listening there, the node fails
with an error.

## Troubleshooting

| Symptom                                                                          | What to check                                                                                                                   |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Pro 2 Image (aiDAPTIV)** is not in the preset list or in the assistant's tools | The three conditions in section 2: the Phison AI SSD is detected, the sd.cpp component is installed, and its row is switched on |
| The installation stops at the service step                                       | The UAC prompt was declined or timed out. Run the installation again and approve it                                             |
| The first image takes much longer than later ones                                | Expected: the models are downloaded and then copied to the AI SSD once                                                          |
