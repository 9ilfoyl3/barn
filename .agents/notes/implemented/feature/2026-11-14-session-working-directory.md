# Agent Note: Sessions can select an explicit working directory and folder attachments

Status: implemented

## Problem

The composer previously showed a non-interactive agent identity chip, while every tool defaulted to Barn's hidden managed workspace. Users could only attach individual files. This did not match how office work is organized by folders and made selected local sources difficult to inspect.

## Decision

Each Session stores an optional working directory. The composer folder chip that originally exposed this value is removed: file access is now represented by the Prompt Bar access-mode control, and new composer sessions use the access mode's user-file scope instead of asking for a project folder. Sessions and tasks can still carry a working directory through the API for existing-session compatibility, terminal context, and relative-path execution.

When a working directory is present:

- relative file paths resolve from it;
- it is included in Host-approved read/write roots alongside Barn's workspace, output, and temp roots;
- Shell uses it as `cwd` and as the workspace-write sandbox root;
- the model prompt includes the current working directory.

Attachment selection now reuses the same floating-layer transition and elevation system as the model picker. The menu has one primary `Files and folders` action, matching the Codex-style Add menu and leaving room for future add actions. Folders are recursively copied into the Session attachment directory, stored in the transcript as directory attachments, and displayed with folder icons. Selected attachments use a horizontal card rail: folders, images, PDFs, office documents, spreadsheets, presentations, archives, text, and code each receive a distinct icon and tint. Image attachments request a bounded thumbnail from the Host. Text, Markdown, CSV, JSON, and code attachments request a bounded UTF-8 text preview of at most 8KB. PDF uses PDF.js to extract first-page text, while DOCX/PPTX/XLSX use ZIP + OOXML extraction for the document body, first slides, or first worksheet. Office previews have a 50MB input cap. Every preview-capable card shows a skeleton placeholder while loading; legacy binary Office formats and unsupported content fall back to a type icon. The preview endpoint only reads inside the managed attachment store.

The previous green-dot `Local workspace` label beside Attach and the later working-directory chip above the composer are both removed. The access-mode chip owns the current user-file scope disclosure. A persisted working directory remains available to execution paths that receive one, but it is no longer presented as a composer setup step.

## Alternatives considered

**Use the selected directory directly as the managed workspace for the entire app.** Rejected because it would mix unrelated Sessions and weaken the stable default workspace.

**Copy the working directory into Barn instead of using it in place.** Rejected because the user explicitly asked for a current working directory, and copying would break ordinary folder workflows.

**Open separate file and folder dialogs from one button without a menu.** Rejected because it would expose implementation categories instead of one extensible Add surface. The single Files and folders action uses the platform-native picker.

**Store only the working directory in renderer state.** Rejected because tool execution happens in the main process and the choice must survive restart.

## Consequences

- Users can work against real local folders rather than only copied files.
- Session summaries and tool execution share one working-directory value.
- Folder attachments are snapshots copied into the managed attachment area.
- A persisted working directory, when supplied by a task or existing session, grants Agent read/write access inside that root except for Barn's credential deny-list.
- Working-directory changes affect subsequent turns; earlier tool results keep their original paths.
