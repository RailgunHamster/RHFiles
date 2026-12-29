// common.js — global state, utilities, i18n, API

const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
const IS_MAC = /Mac/i.test(globalThis.navigator?.platform || '');
const FS_ROOT = IS_MAC ? '/' : 'C:\\';
const DEFAULT_GITHUB_UPDATE_SOURCE = 'https://github.com/RailgunHamster/RHFiles';
const DEFAULT_CNB_UPDATE_SOURCE = 'https://cnb.cool/railgunhamster/RHFiles';

// --- i18n ---
const _builtinEn = { 'cmd.new':'New','cmd.cut':'Cut','cmd.copy':'Copy','cmd.paste':'Paste','cmd.rename':'Rename','cmd.delete':'Delete','cmd.sort':'Sort','cmd.hidden':'Hidden','cmd.refresh':'Refresh','cmd.goBack':'Go Back','cmd.goForward':'Go Forward','cmd.goUp':'Go Up','cmd.openInto':'Open','cmd.newFolder':'New Folder','cmd.newFile':'New File','cmd.batchRename':'Batch Rename','cmd.properties':'Properties','cmd.manageTags':'Manage Tags','cmd.toggleTheme':'Toggle Theme','cmd.togglePreview':'Toggle Preview','cmd.toggleDualPane':'Toggle Dual Pane','cmd.toggleHidden':'Toggle Dot-prefixed Hidden Files','cmd.toggleHiddenTitle':'Dot-prefixed hidden files (Windows hidden/system attributes are separate, in Settings)','cmd.toggleHiddenAttr':'Toggle Hidden-attribute Files','cmd.toggleSystem':'Toggle System Files','cmd.toggleGrouping':'Toggle Grouping','cmd.togglePip':'Toggle PiP','cmd.layoutDetails':'Details Layout','cmd.layoutIcons':'Icons Layout','cmd.layoutThumbnails':'Thumbnails Layout','cmd.layoutCards':'Cards Layout','cmd.layoutColumns':'Columns Layout','cmd.invertSelection':'Invert Selection','cmd.undo':'Undo','cmd.redo':'Redo','cmd.fullscreen':'Fullscreen','cmd.exportData':'Export Data','cmd.importData':'Import Data','cmd.newWindow':'New Window','cmd.quickLook':'Quick Look','cmd.switchPane':'Switch Pane','ctx.open':'Open','ctx.openWith':'Open with...','ctx.cut':'Cut','ctx.copy':'Copy','ctx.paste':'Paste','ctx.rename':'Rename','ctx.delete':'Delete','ctx.newFolder':'New Folder','ctx.selectAll':'Select All','ctx.properties':'Properties','ctx.showHidden':'Show hidden items','ctx.hideHidden':'Hide hidden items','ctx.batchRename':'Batch Rename','ctx.addTag':'Add Tag','ctx.extract':'Extract','ctx.extractEach':'Extract each archive into its own folder','ctx.extractAll':'Extract All','col.name':'Name','col.modified':'Date modified','col.created':'Date created','col.type':'Type','col.size':'Size','sidebar.tree':'Directory Tree','sidebar.quickAccess':'Quick access','sidebar.thisPC':'This PC','sidebar.tags':'Tags','sidebar.recent':'Recent','preview.title':'Preview','preview.selectFile':'Select a file to preview','preview.noPreview':'No preview available','preview.binary':'Binary file','batchRename.title':'Batch Rename','batchRename.find':'Find','batchRename.replace':'Replace','properties.title':'Properties','settings.title':'Settings','settings.language':'Language','settings.theme':'Theme','settings.shortcuts':'Keyboard Shortcuts','tag.manage':'Manage Tags','archive.title':'Archive','btn.cancel':'Cancel','btn.rename':'Rename','btn.ok':'OK','btn.add':'Add','btn.save':'Save','nav.home':'Home','nav.newTab':'New Tab','group.items':'{count} items','notice.pipOn':'PiP mode on','notice.pipOff':'PiP mode off','notice.searchHistoryCleared':'Search history cleared','status.items':'{count} items','status.item':'{count} item','status.folders':'{count} folders','status.folder':'{count} folder','status.files':'{count} files','status.file':'{count} file','status.error':'Error: {error}','status.searching':'Searching...','status.searchError':'Search error: {error}','home.desktop':'Desktop','home.downloads':'Downloads','home.documents':'Documents','home.pictures':'Pictures','home.music':'Music','home.videos':'Videos','home.noRecent':'No recent items','search.placeholder':'Search...','search.quickSearch':'Quick Search','search.modeNormal':'Normal','search.modeRegex':'Regex','search.modeWildcard':'Wildcard','search.modeTooltip':'{mode} mode','search.results':'{count} results','search.builtin':'Built-in','search.everythingNotRunning':'Everything not running','search.downloadEverything':'Download Everything','search.changeEngine':'Change in Settings','search.recent':'Recent','search.clear':'Clear','alert.cannotNavArchive':'Cannot navigate into archive','alert.pipFailed':'PiP failed: {error}','confirm.updateAvailable':'Update {version} available','cloud.synced':'Synced','cloud.onlineOnly':'Online only','cloud.syncing':'Syncing','cloud.locallyAvailable':'Locally available','ctx.moreOptions':'Show more options' };
Object.assign(_builtinEn, {
  'pdf.title':'Convert Markdown to PDF',
  'ctx.generateAs':'Generate as',
  'pdf.provider':'Converter',
  'pdf.start':'Create PDF',
  'pdf.help':'Convert locally; the source file is never changed. Existing PDFs are not overwritten.',
  'pdf.custom':'Local converter configuration',
  'pdf.configHelp':'Edit document-converters.json to add local command providers without rebuilding RHFiles.',
  'pdf.temporaryHelp':'Temporary conversion files are cleaned automatically. Interrupted jobs are recovered at next startup.',
  'pdf.editConfig':'Edit converter configuration',
  'pdf.invalidName':'Enter a valid new PDF filename.',
  'pdf.task':'Converting {name} to PDF',
  'pdf.complete':'Created {name}',
  'cmd.quickLook': 'Quick Preview',
  'cmd.toggleFavorite': 'Add or remove current folder from Favorites',
  'cmd.nextTab': 'Next Tab',
  'cmd.previousTab': 'Previous Tab',
  'settings.previewDefaultOpen': 'Open preview pane by default',
  'ctx.preview': 'Preview',
  'ctx.extractHere': 'Extract directly into current folder',
  'ctx.extractTo': 'Extract into the "{name}" folder',
  'archive.missingVolume': 'Archive entry volume is missing: {path}. Keep all parts in the same folder; numbered volumes need .001, RAR needs its first volume, and z01/z02 sets need the final .zip file.',
  'ctx.playFolderWithVlc': 'Play folder with VLC',
  'ctx.shareQQ': 'QQ',
  'ctx.shareWechat': 'WeChat',
  'ctx.shareFeishu': 'Feishu',
  'ctx.loadingShares': 'Loading shared folders...',
  'ctx.sharesUnavailable': 'Shared folders unavailable',
  'sidebar.favorites': 'Favorites',
  'sidebar.noFavorites': 'No favorites yet',
  'preview.loading': 'Loading preview...',
  'preview.open': 'Open selected item',
  'notice.favoriteAdded': 'Added to Favorites',
  'notice.favoriteRemoved': 'Removed from Favorites',
  'notice.fontInstalled': 'Font installed',
  'notice.pathCopied': 'Path copied',
  'notice.pathsCopied': '{count} paths copied',
  'ctx.copyPaths': 'Copy {count} Paths',
  'cmd.copyPaths': 'Copy selected paths',
  'favorites.add': 'Add folder to Favorites',
  'favorites.remove': 'Remove from Favorites',
  'favorites.addCurrent': 'Add current folder to Favorites',
  'favorites.removeCurrent': 'Remove current folder from Favorites',
  'search.scopeFolderTitle': 'Search this folder (click for global search)',
  'search.scopeGlobalTitle': 'Search everywhere (click for folder search)',
  'search.inFolderPlaceholder': 'Search in {folder}',
  'search.globalPlaceholder': 'Search everywhere',
  'search.scopeFolder': 'In {folder}',
  'search.scopeGlobal': 'Everywhere',
  'search.resultCount': '{count} results',
  'typeSearch.loading': '{query} \u00b7 matching names and Pinyin...',
  'typeSearch.hint': '{query} \u00b7 {current}/{total} \u00b7 {next} next, {previous} previous',
  'typeSearch.noMatch': '{query} \u00b7 no matching item',
  'typeSearch.loadingDetail': 'Matching names and Pinyin...',
  'typeSearch.hintDetail': '{current}/{total} \u00b7 {next} next, {previous} previous',
  'typeSearch.noMatchDetail': 'No matching item',
  'cmd.typeSearchNext': 'Next typed-search match',
  'cmd.typeSearchPrevious': 'Previous typed-search match',
  'cmd.jumpFirst': 'Jump to First Item',
  'cmd.jumpLast': 'Jump to Last Item',
  'cmd.commandPalette': 'Command Palette',
  'cmd.newTab': 'New Tab',
  'cmd.closeTab': 'Close Tab',
  'btn.retry': 'Retry',
  'btn.create': 'Create',
  'dialog.newFileName': 'File name:',
  'dialog.newFileTitle': 'New File',
  'dialog.newFileDefault': 'New File',
  'dialog.newFolderDefault': 'New Folder',
  'dialog.permLoading': 'Reading permissions...',
  'dialog.permLoadFailed': 'Unable to read permissions: {error}',
  'dialog.permTimedOut': 'Permission lookup timed out after 10 seconds.',
  'status.openingPowerShell': 'Opening PowerShell...',
  'alert.openPowerShellFailed': 'Failed to open PowerShell: {error}',
  'status.openingProgram': 'Opening {name}...',
  'status.processingAction': '{name}...',
  'status.compressing': 'Compressing {name}...',
  'status.merging': 'Merging folders...',
  'status.deleting': 'Deleting...',
  'alert.openProgramFailed': 'Failed to open {name}: {error}',
  'alert.openFileFailed': 'Failed to open file: {error}',
  'alert.copyPathFailed': 'Failed to copy path: {error}',
  'alert.actionFailed': '{name} failed: {error}',
  'status.extracting': 'Extracting {name}...',
  'template.textFile': 'Text File',
  'template.htmlFile': 'HTML File',
  'template.jsonFile': 'JSON File',
  'template.markdownFile': 'Markdown File',
  'template.jsFile': 'JavaScript File',
  'template.cssFile': 'CSS File',
  'template.pythonFile': 'Python File',
  'template.rustFile': 'Rust Source File',
  'template.xmlFile': 'XML File',
  'template.yamlFile': 'YAML File',
  'template.shellFile': 'Shell Script',
  'template.batchFile': 'Batch File',
  'cmd.group': 'Group',
  'cmd.toggleSearchScope': 'Toggle folder/global search',
  'cmd.syncSystemDialog': 'Show RHFiles locations beside a Windows file dialog',
  'settings.categoryIntegration': 'Windows integration',
  'settings.categoryIntegrationDesc': 'Choose from all open RHFiles locations beside Windows file dialogs and File Explorer.',
  'settings.integrationEnabled': 'Enable the Windows file-window companion',
  'settings.integrationExplorer': 'File Explorer',
  'settings.integrationFileDialog': 'Windows file dialogs',
  'settings.integrationExplorerHelp': 'Show the companion beside File Explorer windows.',
  'settings.integrationFileDialogHelp': 'Show the companion beside Open/Save dialogs from browsers and desktop apps.',
  'settings.integrationExperimental': 'EXPERIMENTAL',
  'settings.integrationBehaviorTitle': 'Show an RHFiles location list',
  'settings.integrationBehaviorBody': 'A companion list appears automatically beside a Windows Open/Save dialog or File Explorer. Beside Explorer, it can activate an existing RHFiles location or open the folder in a new tab. Collapse it to paths only, or turn it off from its power button and re-enable it here.',
  'settings.integrationTargetsTitle': 'Supported in this first version',
  'settings.integrationTargetsBody': 'Native Windows file pickers and File Explorer.',
  'settings.integrationShortcutTitle': 'Show-list shortcut (optional)',
  'settings.integrationEditShortcut': 'Edit shortcut',
  'settings.integrationShortcutHelp': 'The list appears automatically. The shortcut only brings it back and focuses it.',
  'settings.integrationNoShortcut': 'Not configured',
  'settings.integrationStatusDisabled': 'Integration is off.',
  'settings.integrationStatusNoFolder': 'No filesystem folder is open in RHFiles.',
  'settings.integrationStatusReady': 'Ready · {count} open locations available',
  'settings.integrationStatusStarting': 'Starting the Windows integration worker...',
  'settings.integrationStatusError': 'Integration failed to start: {error}',
  'notice.integrationEnabled': 'Windows file-dialog integration enabled',
  'notice.integrationDisabled': 'Windows file-window companion disabled',
  'notice.integrationExplorerDisabled': 'File Explorer companion disabled',
  'notice.integrationFileDialogDisabled': 'Windows file-dialog companion disabled',
  'notice.noClosedTab': 'No recently closed tab to restore',
  'cmd.reopenTab': 'Reopen Closed Tab',
  'tab.reopen': 'Reopen closed tab',
  'settings.confirmDelete': 'Confirm before deleting to the Recycle Bin',
  'settings.confirmDeleteHelp': 'Turn off to delete immediately with Delete. Permanent deletion (Shift+Delete) always requires confirmation.',
  'settings.typeSearchTimeout': 'Keep the type-search highlight for',
  'settings.typeSearchTimeout3s': '3 seconds',
  'settings.typeSearchTimeout10s': '10 seconds (default)',
  'settings.typeSearchTimeout30s': '30 seconds',
  'settings.typeSearchTimeoutPermanent': 'Until Esc or leaving the folder',
  'settings.typeSearchTimeoutHelp': 'How long the typed-search highlight stays after you stop typing. It always disappears on Esc or when you navigate away.',
  'settings.showHidden': 'Show dot-prefixed hidden files',
  'settings.showHiddenHelp': 'Traditional hidden files whose name starts with a dot (.git, .gitignore). Shown by default; the toolbar eye button and Ctrl+H toggle the same setting.',
  'settings.showHiddenAttr': 'Show items with the hidden attribute',
  'settings.showSystem': 'Show protected operating system files',
  'settings.showWindowsHiddenHelp': 'These two mirror Explorer\'s \u201cHidden items\u201d and \u201cHide protected operating system files\u201d check boxes. Both stay off by default, which matches Explorer\'s default view.',
  'settings.noticeDuration': 'Hide success notices after',
  'settings.noticeDuration1s': '1 second',
  'settings.noticeDuration2s': '2 seconds',
  'settings.noticeDuration5s': '5 seconds',
  'settings.noticeDuration10s': '10 seconds',
  'settings.noticeDuration15s': '15 seconds (default)',
  'settings.noticeDuration30s': '30 seconds',
  'settings.noticeDuration60s': '60 seconds (1 minute)',
  'settings.noticeDuration120s': '120 seconds (2 minutes)',
  'settings.noticeDuration180s': '180 seconds (3 minutes)',
  'settings.noticeDuration360s': '360 seconds (6 minutes)',
  'settings.noticeDurationPermanent': 'Keep until dismissed',
  'settings.noticeDurationHelp': 'Applies to completed task cards and success notices in the bottom-right corner. Errors and warnings always stay until dismissed.',
  'confirm.networkDeleteHint': 'Network locations have no Recycle Bin: these items will be deleted permanently.',
  'address.suggestHistory': 'Recent',
  'address.suggestFolder': 'Folder',
  'notice.integrationExternalOnly': 'The locations list opens beside a Windows Open/Save dialog or File Explorer',
  'ctx.convertFormat': 'Convert format…',
  'convert.title': 'Convert format',
  'convert.outputFormat': 'Output format',
  'convert.outputName': 'Output filename',
  'convert.quality': 'Quality',
  'convert.qualityVeryHigh': 'Very high',
  'convert.qualityHigh': 'High',
  'convert.qualityBalanced': 'Balanced',
  'convert.qualitySmall': 'Smaller file',
  'convert.videoCodec': 'Video codec',
  'convert.codecAuto': 'Automatic',
  'convert.preset': 'Encoding speed',
  'convert.presetFast': 'Fast',
  'convert.presetBalanced': 'Balanced',
  'convert.presetSlow': 'Slow / smaller',
  'convert.presetVerySlow': 'Very slow / smallest',
  'convert.resolution': 'Resolution',
  'convert.original': 'Keep original',
  'convert.audioBitrate': 'Audio bitrate',
  'convert.sampleRate': 'Sample rate',
  'convert.channels': 'Channels',
  'convert.stereo': 'Stereo',
  'convert.mono': 'Mono',
  'convert.maxWidth': 'Maximum width',
  'convert.overwrite': 'Overwrite an existing output file',
  'convert.start': 'Start conversion',
  'convert.ffmpegChecking': 'Detecting FFmpeg…',
  'convert.ffmpegReady': 'FFmpeg is ready: {path}\n{version}',
  'convert.ffmpegMissing': 'FFmpeg is unavailable: {error}',
  'convert.ffmpegUnknownError': 'Unknown error',
  'convert.ffmpegRequired': 'Configure a working ffmpeg.exe in Settings first.',
  'convert.invalidName': 'Enter a valid Windows filename.',
  'convert.extensionMismatch': 'The output filename must end in .{format}.',
  'convert.taskTitle': 'Converting {name}',
  'convert.complete': 'Conversion complete: {name}',
  'convert.failedShort': 'Conversion failed. The detailed reason is shown in File operations.',
  'settings.ffmpegTitle': 'Media format conversion',
  'settings.ffmpegHelp': 'Video, audio, and image conversion uses FFmpeg. RHFiles checks portable, bundled, and PATH locations.',
  'settings.ffmpegPath': 'FFmpeg path',
  'settings.ffmpegDetect': 'Detect FFmpeg',
  'settings.archiveToolsTitle': 'External compression tools',
  'settings.archiveToolsHelp': 'Auto-detect compression tools or customize their executable and arguments.',
  'settings.archiveExecutable': 'Executable',
  'settings.archiveExecutablePlaceholder': 'Leave blank to detect automatically',
  'settings.archiveArguments': 'Arguments (one exact argument per line)',
  'settings.archiveArgumentsHelp': '{dest} is the output archive. {sources} must be on its own line. Do not add quotes.',
  'settings.archiveAutoDetect': 'Automatic detection',
  'settings.archiveCustomPath': 'Custom executable',
  'settings.archiveResetTool': 'Reset this tool',
  'settings.archiveMissingDestination': 'The arguments must contain {dest}.',
  'settings.archiveMissingSources': '{sources} must appear on its own line.',
  'ctx.openCmd': 'Open in Command Prompt',
  'ctx.openPowerShell': 'Open in PowerShell',
  'confirm.deleteTitle': 'Move to Recycle Bin',
  'confirm.recycleBinHint': 'You can restore these items from the Recycle Bin.',
  'confirm.deviceRecycleBinHint': 'RHFiles device items go to the Recycle Bin on the computer hosting them. Restore them on that computer.',
  'confirm.permanentDeleteTitle': 'Permanently delete',
  'confirm.permanentDeleteItem': 'Permanently delete "{name}"?',
  'confirm.permanentDeleteItems': 'Permanently delete {count} items?',
  'confirm.permanentDeleteWarning': 'This bypasses the Recycle Bin and cannot be undone.',
  'confirm.permanentDeleteFinalTitle': 'Final deletion confirmation',
  'confirm.permanentDeleteFinalWarning': 'This is the final confirmation. The selected items cannot be recovered by RHFiles.',
  'btn.continue': 'Continue',
  'btn.copy': 'Copy',
  'btn.move': 'Move',
  'btn.deletePermanently': 'Delete permanently',
  'ctx.deletePermanently': 'Delete permanently',
  'cmd.deletePermanently': 'Permanently delete selected items',
  'status.deletingPermanently': 'Permanently deleting...',
  'dragDrop.title': 'Copy or move items?',
  'dragDrop.item': 'Choose what to do with "{name}".',
  'dragDrop.items': 'Choose what to do with {count} items.',
  'dragPreview.folders': 'Dragging {count} folders',
  'dragPreview.files': 'Dragging {count} files',
  'dragPreview.items': 'Dragging {count} items',
  'dragDrop.destination': 'Destination: {path}',
  'alert.copyFailed': 'Copy failed: {error}',
  'preview.truncated': 'Large file · preview shortened',
  'preview.json.mode': 'JSON display mode',
  'preview.json.source': 'Source',
  'preview.json.tree': 'Tree',
  'preview.json.incomplete': 'Only the beginning was read. The tree needs the complete JSON document.',
  'preview.json.invalid': 'This JSON is incomplete or invalid. Switch to Source to read it.',
  'preview.json.limit': 'This JSON is too large or deeply nested for the tree. Switch to Source to read it.',
  'preview.json.previous': 'Previous',
  'preview.json.next': 'Next',
  'preview.json.unavailable': 'No JSON preview is open.',
  'preview.html.mode': 'HTML display mode',
  'preview.html.preview': 'Preview',
  'preview.html.source': 'Source',
  'preview.html.unavailable': 'No HTML preview is open.',
  'preview.truncatedDetail': 'Only the beginning is shown to keep RHFiles responsive ({count} characters total).',
  'preview.image.displayMode': 'Image display mode',
  'preview.image.contain': 'Fit',
  'preview.image.cover': 'Fill',
  'preview.image.width': 'Fit width',
  'preview.image.actual': '1:1',
  'tb.mediaWaterfall': 'Media Waterfall Preview',
  'cmd.mediaWaterfall': 'Media Waterfall Preview (Recursive)',
  'ctx.mediaWaterfall': 'Media Waterfall Preview (Include Subfolders)',
  'waterfall.title': 'Media Waterfall Preview',
  'waterfall.imageUnavailable': 'Cannot load the image. Check the file format and connection.',
  'waterfall.partial': 'Partial results',
  'waterfall.localOnly': 'Select a local, mounted or shared RHFiles device folder',
  'waterfall.filterType': 'Filter by media type',
  'waterfall.all': 'All',
  'waterfall.images': 'Images',
  'waterfall.videos': 'Videos',
  'waterfall.searchPlaceholder': 'Search filename or subfolder…',
  'waterfall.filterFolder': 'Filter by subfolder',
  'waterfall.allFolders': 'All subfolders',
  'waterfall.rootFolderOnly': 'Root folder only',
  'waterfall.sortLabel': 'Sort order',
  'waterfall.sortModifiedDesc': 'Modified ↓',
  'waterfall.sortModifiedAsc': 'Modified ↑',
  'waterfall.sortCreatedDesc': 'Created ↓',
  'waterfall.sortNameAsc': 'Name',
  'waterfall.sortFolderAsc': 'Folder path',
  'waterfall.sortSizeDesc': 'Size ↓',
  'waterfall.sortShuffle': 'Shuffle',
  'waterfall.shuffle': 'Shuffle',
  'waterfall.densityLabel': 'Masonry density',
  'waterfall.densityLarge': 'Large',
  'waterfall.densityRoomy': 'Roomy',
  'waterfall.densityStandard': 'Standard',
  'waterfall.densityDense': 'Dense',
  'waterfall.captions': 'Show paths',
  'waterfall.autoScrollStart': 'Auto scroll',
  'waterfall.autoScrollPause': 'Pause scroll',
  'waterfall.autoScrollSpeed': 'Auto scroll speed',
  'waterfall.select': 'Select',
  'waterfall.exitSelect': 'Done',
  'waterfall.clearSelection': 'Clear',
  'waterfall.selectedCount': '{count} selected',
  'waterfall.refresh': 'Refresh',
  'waterfall.exit': 'Exit',
  'waterfall.scanningShort': 'Scanning folder tree…',
  'waterfall.scanningTitle': 'Scanning images and videos…',
  'waterfall.scanningDetail': 'Collecting media files across this folder and all nested subfolders.',
  'waterfall.scanFailed': 'Failed to scan folder',
  'waterfall.emptyTitle': 'No media found',
  'waterfall.emptyFolder': 'No images or videos were found in this folder tree.',
  'waterfall.emptyFiltered': 'No media items match the current filter or search.',
  'waterfall.statsTotal': '{count} items · {folders} folders',
  'waterfall.statsFiltered': '{shown} / {total} items',
  'waterfall.truncatedShort': 'Limit reached',
  'waterfall.zoomIn': 'Zoom in',
  'waterfall.zoomOut': 'Zoom out',
  'waterfall.zoomFit': 'Fit',
  'waterfall.locateFolder': 'Reveal in folder',
  'waterfall.openFolderNewTab': 'Open folder in new tab',
  'waterfall.builtInViewer': 'Built-in viewer',
  'waterfall.systemApp': 'System app',
  'waterfall.closeLightbox': 'Close preview',
  'waterfall.previous': 'Previous',
  'waterfall.next': 'Next',
  'waterfall.viewImage': 'View image',
  'waterfall.playVideo': 'Play video',
  'waterfall.videoCodecUnsupported': 'This video codec is not supported in the web player. Open it in the RHFiles built-in player or your system app.',
  'waterfall.copiedFiles': 'Copied {count} file(s)',
  'waterfall.deletedCount': 'Moved {count} file(s) to Recycle Bin',
  'settings.enableGlobalSearch': 'Enable global search',
  'settings.addShortcut': 'Add key binding',
  'settings.removeShortcut': 'Remove last key binding',
  'search.globalDisabledTitle': 'Global search is disabled in Settings',
  'tab.close': 'Close tab',
  'tab.pin': 'Pin tab',
  'tab.unpin': 'Unpin tab',
  'tab.pinned': 'Pinned tab',
  'tab.duplicate': 'Duplicate tab',
  'tab.closeOthers': 'Close other tabs',
  'tab.closeRight': 'Close tabs to the right',
  'status.pastingWindowsClipboard': 'Pasting from Windows clipboard...',
  'pane.leftTabs': 'Left pane tabs',
  'pane.right': 'Right pane',
  'tasks.title': 'File operations',
  'tasks.expand': 'Expand file operations',
  'tasks.collapse': 'Collapse file operations',
  'tasks.clearFinished': 'Clear finished tasks',
  'tasks.dismiss': 'Dismiss task',
  'tasks.activeCount': '{count} active',
  'tasks.failedCount': '{count} need attention',
  'tasks.finishedCount': '{count} finished',
  'tasks.noActive': 'No active tasks',
  'tasks.waiting': 'Waiting...',
  'tasks.complete': 'Completed',
  'tasks.failed': 'Failed',
  'tasks.attention': 'Needs attention',
  'tasks.cancelled': 'Cancelled',
  'tasks.cancelling': 'Cancelling...',
  'tasks.calculating': 'Calculating size...',
  'tasks.preparing': 'Preparing...',
  'tasks.finishing': 'Finishing...',
  'tasks.itemCount': 'Item {current} of {total}',
  'tasks.entryCount': '{completed} / {total} entries',
  'tasks.scannedCount': '{count} entries scanned',
  'tasks.scannedSize': '{size} scanned',
  'tasks.remaining': '{time} remaining',
  'tasks.seconds': '{count}s',
  'tasks.minutes': '{count}m',
  'tasks.hours': '{count}h',
  'tasks.hoursMinutes': '{hours}h {minutes}m',
  'tasks.interruptedTitle': 'Interrupted {operation}',
  'tasks.recovered': 'Recovered operation',
  'tasks.recovery.partialRemoved': 'The incomplete destination was removed. The source and previous destination were kept.',
  'tasks.recovery.completedAfterRestart': 'The completed destination was kept and temporary recovery files were cleaned.',
  'tasks.recovery.moveKeptBoth': 'The destination is complete. The source was also kept because RHFiles stopped before the move finished.',
  'tasks.recovery.recycleDeleteInterrupted': '{completed} of {total} selected items reached the Recycle Bin before RHFiles stopped; the remaining items were left in place.',
  'tasks.recovery.permanentDeleteInterrupted': 'Permanent deletion stopped after {completed} of {total} selected items. Completed data cannot be restored; the current folder may be partially deleted.',
  'tasks.recovery.recoveryFailed': 'Automatic cleanup failed. Check the source and destination before retrying.',
  'tasks.deleteCancelledDetail': 'Stopped after {completed} of {total} selected items.',
  'update.failureLocked': 'The last RHFiles{version} installation failed because another program was using the install folder. Close it and retry; restart Windows if the problem remains.',
  'update.failurePermission': 'The last RHFiles{version} installation failed because the install folder could not be modified. Check its permissions or retry as administrator.',
  'update.failureDiskSpace': 'The last RHFiles{version} installation failed because the disk did not have enough free space. Free some space and retry.',
  'update.failurePackage': 'The last RHFiles{version} installation failed because the update package was corrupt or failed verification. Download the update again.',
  'update.failureNetwork': 'The update check or download failed because RHFiles could not reach the update source. Check the network, source address, and proxy settings.',
  'update.failureUnknown': "The last update failed. The system's detailed reason is shown below.",
  'update.failureLockHint': 'Find the lock: open Resource Monitor → CPU → Associated Handles, then search for {path}',
  'update.failureDetail': 'System report: {error}',
  'update.openLog': 'Open update log',
  'update.openLogFailed': 'Unable to open the update log: {error}',
  'pane.leftFiles': 'Files in the left pane',
  'pane.rightFiles': 'Files in the right pane',
  'nav.loadingTitle': 'Opening folder...',
  'nav.folderLoadTimedOut': 'Folder loading timed out after 10 seconds',
  'nav.folderEmpty': 'This folder is empty',
  'sidebar.rhfilesDevices': 'RHFiles devices',
  'sidebar.networkLocations': 'Network locations',
  'sidebar.usbDevices': 'USB devices · MTP',
  'sidebar.customizeOrder': 'Sidebar group order',
  'sidebar.orderHelp': 'Drag a group’s sidebar grip to move the entire group, or use the arrows below. Changes are saved automatically.',
  'sidebar.reorderHint': 'Drag to reorder the whole group; click to configure. When focused, use Up / Down to move.',
  'sidebar.reorderGroup': 'Reorder {name}',
  'sidebar.moveUp': 'Move up',
  'sidebar.moveDown': 'Move down',
  'nav.startupTimedOutDetail': 'RHFiles startup did not finish. Try again; diagnostic details were written to the application log.',
  'settings.historyRefreshing': 'Offline history is ready; refreshing from the selected update source...',
  'archive.actualConflicts': '{count} archive file(s) have the same name as existing destination files. Choose how to handle all matching files in this extraction.',
  'archive.viewConflicts': 'View conflicting files',
  'archive.moreConflicts': '{count} more conflicts',
  'archive.inputProtected': 'A target is an input archive volume. Replace is disabled to avoid corrupting the archive; choose Skip or Keep Both.',
  'archive.typeConflict': 'Extraction stopped: a file and a folder (or a linked path) conflict at {path}. Existing content was kept.',
  'archive.sourceConflict': 'Extraction stopped to avoid overwriting an input archive volume: {path}. Choose Skip or Keep Both.',
});
const I18N = { en: _builtinEn };
const BUNDLED_I18N_FILES = [
  { code: 'en', name: 'English', url: 'i18n/en.json' },
  { code: 'zh', name: '\u4e2d\u6587', url: 'i18n/zh.json' },
];
const I18N_FILE_TIMEOUT_MS = 2500;

function detectDefaultLanguage(languages) {
  const preferred = Array.isArray(languages)
    ? languages
    : (navigator.languages?.length ? navigator.languages : [navigator.language]);
  for (const language of preferred) {
    const normalized = String(language || '');
    if (/^zh(?:-|$)/i.test(normalized)) return 'zh';
    if (/^en(?:-|$)/i.test(normalized)) return 'en';
  }
  return 'en';
}

let _lang = localStorage.getItem('rhfiles-lang') || detectDefaultLanguage();
let _i18nReady = false;

async function initI18n() {
  const results = await Promise.allSettled(BUNDLED_I18N_FILES.map(async file => {
    // These are local, bundled assets. A damaged WebView request must not hold
    // the whole application at a blank startup screen forever; the compact
    // built-in English dictionary remains usable as the last-resort fallback.
    await withTimeout((async () => {
      const resp = await fetch(file.url, {cache:'no-store'});
      if (!resp.ok) throw new Error(`Unable to load ${file.url}: HTTP ${resp.status}`);
      const data = await resp.json();
      const code = data._meta?.code || file.code;
      I18N[code] = data;
      I18N[code]._name = data._meta?.name || file.name || code;
    })(), I18N_FILE_TIMEOUT_MS, `Loading ${file.url} timed out`);
  }));
  results.forEach((result, index) => {
    if (result.status !== 'rejected') return;
    call('log_error', {
      message: `Bundled language resource ${BUNDLED_I18N_FILES[index].url}: ${String(result.reason)}`,
      source: 'startup-language',
      stack: result.reason?.stack || '',
    }).catch(() => {});
  });
  _i18nReady = true;
}

function t(key, params) {
  const mac = IS_MAC ? {
    'ctx.openFolderInExplorer': ['在 Finder 中打开','Open in Finder'],
    'ctx.openContainingFolderInExplorer': ['在 Finder 中显示','Show in Finder'],
    'ctx.openCmd': ['在终端中打开','Open in Terminal'],
    'settings.desktopIsolation': ['数据按 macOS 用户独立保存；暂不按 Spaces 自动隔离。','Data is isolated by macOS user; automatic Spaces isolation is not supported.'],
    'update.unmanaged': ['Mac 版请手动安装新版 .app；尚未配置签名自动更新。','Install the new macOS .app manually; signed automatic updates are not configured.'],
    'search.builtin': ['文件系统搜索','Filesystem search'],
    'mac.downloads': ['下载 Mac 构建','Download Mac builds'],
    'update.statusDisabled': ['Mac 版目前手动更新：安装新版 .app 即可保留用户数据。','macOS currently uses manual updates: replace the .app; user data is preserved.'],
    'update.statusBootstrap': ['Mac 版请下载新的 .app，不使用 Windows 更新程序。','Download the new macOS .app; Windows updates are not used.'],
    'settings.searchBehaviorBody': ['默认搜索当前文件夹。全局模式搜索用户主目录；支持拼音、通配符和正则，扫描最多 5 秒 / 100,000 项，结果可能不完整。','Search the current folder by default, or your home folder in global mode. Pinyin, wildcards and regex are supported; the 5-second / 100,000-entry scan limit may yield partial results.'],
    'search.scopeGlobal': ['用户主目录','Home folder'],
    'notice.certInstalled': ['已在钥匙串访问中打开，请按系统提示安装。','Opened in Keychain Access; follow the system installation prompts.'],
    'notice.fontInstalled': ['已在字体册中打开，请按系统提示安装。','Opened in Font Book; follow the system installation prompts.'],
  } : {};
  const val = mac[key]?.[_lang.startsWith('zh') ? 0 : 1] || (I18N[_lang] && I18N[_lang][key]) || I18N.en[key] || key;
  if (!params) return val;
  return val.replace(/\{(\w+)\}/g, (_, k) => params[k] !== undefined ? params[k] : '{' + k + '}');
}

const LOCALIZED_NEW_DEFAULTS = {
  'zh-tw': { folder: '\u65b0\u589e\u8cc7\u6599\u593e', file: '\u65b0\u589e\u6a94\u6848' },
  'zh-hk': { folder: '\u65b0\u589e\u8cc7\u6599\u593e', file: '\u65b0\u589e\u6a94\u6848' },
  'zh-mo': { folder: '\u65b0\u589e\u8cc7\u6599\u593e', file: '\u65b0\u589e\u6a94\u6848' },
  'zh-hant': { folder: '\u65b0\u589e\u8cc7\u6599\u593e', file: '\u65b0\u589e\u6a94\u6848' },
  'zh': { folder: '\u65b0\u5efa\u6587\u4ef6\u5939', file: '\u65b0\u5efa\u6587\u4ef6' },
  'en': { folder: 'New Folder', file: 'New File' },
  'ja': { folder: '\u65b0\u3057\u3044\u30d5\u30a9\u30eb\u30c0\u30fc', file: '\u65b0\u3057\u3044\u30d5\u30a1\u30a4\u30eb' },
  'ko': { folder: '\uc0c8 \ud3f4\ub354', file: '\uc0c8 \ud30c\uc77c' },
  'de': { folder: 'Neuer Ordner', file: 'Neue Datei' },
  'fr': { folder: 'Nouveau dossier', file: 'Nouveau fichier' },
  'es': { folder: 'Nueva carpeta', file: 'Nuevo archivo' },
  'pt': { folder: 'Nova pasta', file: 'Novo arquivo' },
  'ru': { folder: '\u041d\u043e\u0432\u0430\u044f \u043f\u0430\u043f\u043a\u0430', file: '\u041d\u043e\u0432\u044b\u0439 \u0444\u0430\u0439\u043b' },
  'it': { folder: 'Nuova cartella', file: 'Nuovo file' },
  'nl': { folder: 'Nieuwe map', file: 'Nieuw bestand' },
  'pl': { folder: 'Nowy folder', file: 'Nowy plik' },
  'tr': { folder: 'Yeni Klas\u00f6r', file: 'Yeni Dosya' },
  'vi': { folder: 'Th\u01b0 m\u1ee5c m\u1edbi', file: 'T\u1ec7p m\u1edbi' },
  'th': { folder: '\u0e42\u0e1f\u0e25\u0e40\u0e14\u0e2d\u0e23\u0e4c\u0e43\u0e2b\u0e21\u0e48', file: '\u0e44\u0e1f\u0e25\u0e4c\u0e43\u0e2b\u0e21\u0e48' },
  'ar': { folder: '\u0645\u062c\u0644\u062f \u062c\u062f\u064a\u062f', file: '\u0645\u0644\u0641 \u062c\u062f\u064a\u062f' },
};

function localizedNewItemDefault(kind, lang) {
  const active = String(lang || _lang || 'en').trim();
  const key = kind === 'folder' ? 'dialog.newFolderDefault' : 'dialog.newFileDefault';
  const translated = I18N[active]?.[key];
  if (translated) return translated;
  const normalized = active.toLowerCase().replace(/_/g, '-');
  const fallback = LOCALIZED_NEW_DEFAULTS[normalized]?.[kind]
    || LOCALIZED_NEW_DEFAULTS[normalized.split('-')[0]]?.[kind];
  return fallback || I18N.en[key] || (kind === 'folder' ? 'New Folder' : 'New File');
}

function defaultNewFolderName(lang) { return localizedNewItemDefault('folder', lang); }
function defaultNewFileName(lang) { return localizedNewItemDefault('file', lang); }

function _syncNewFileOnApply() {
  if (typeof syncNewFileDialogDefaultName === 'function') syncNewFileDialogDefaultName();
}

function setLang(l) {
  _lang = I18N[l] ? l : 'en';
  localStorage.setItem('rhfiles-lang', _lang);
  applyI18n();
  if(typeof deviceBrowser!=='undefined')deviceBrowser.paint();
  const settingsDialog = document.getElementById('settings-dialog');
  if (settingsDialog?.style.display === 'flex' && typeof openSettings === 'function') openSettings();
}
function applyI18n() {
  document.documentElement.lang = _lang;
  call('set_tray_language', { language: _lang }).catch(() => {});
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    const label = t(el.dataset.i18nTitle);
    el.title = label;
    el.setAttribute('aria-label', label);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
  if (typeof initCommands === 'function') initCommands();
  if (typeof updateSearchScopeUI === 'function') updateSearchScopeUI();
  if (typeof updateFavoriteButtons === 'function') updateFavoriteButtons();
  if (typeof renderPinnedFolders === 'function') renderPinnedFolders();
  if (typeof refreshSidebarOrderLabels === 'function') refreshSidebarOrderLabels();
  if (typeof renderOperationCenter === 'function') renderOperationCenter();
  if (typeof renderTabs === 'function' && G?.tabs) renderTabs();
  if (typeof renderFiles === 'function' && typeof getTab === 'function' && getTab()) {
    renderFiles(getTab(), 'file-list', 'status-count', 'status-selection');
    if (G.dualOn) renderFiles(G.rp, 'right-file-list', 'right-status-count', null, true);
  }
  if (document.getElementById('home-page')?.style.display !== 'none' && typeof showHomePage === 'function') showHomePage();
  _syncNewFileOnApply();
}
function getAvailableLanguages() {
  const langs = [{ code: 'en', name: 'English' }];
  for (const [code, data] of Object.entries(I18N)) {
    if (code === 'en') continue;
    langs.push({ code, name: data._name || data._meta?.name || code });
  }
  return langs;
}

// --- state ---
let G = {};
window.G = G;
G.tabs = [{ id: 0, path: FS_ROOT, history: [], historyIdx: -1, entries: [], sel: new Set(), lastIdx: -1, sortF: "name", sortAsc: true, pinned: false, _loaded: false }];
G.closedTabs = [];
G.activeTab = 0;
G.nextTabId = 1;
G.sortField = "name";
G.sortAsc = true;
// Visibility mirrors Explorer's independent judgements, with one deliberate
// difference: the dot-prefixed "traditional" hidden files stay visible by
// default and keep the historical "show hidden items" toggle (toolbar eye,
// Ctrl+H, Settings). The Windows attributes are hidden by default and are
// configured from Settings:
//   rhfiles-showDotfiles    names starting with "."     (default on)
//   rhfiles-showHiddenAttr  FILE_ATTRIBUTE_HIDDEN       (default off)
//   rhfiles-showSystem      FILE_ATTRIBUTE_SYSTEM       (default off)
const _legacyShowHidden = localStorage.getItem('rhfiles-showHidden');
const _storedShowDotfiles = localStorage.getItem('rhfiles-showDotfiles');
G.showDotfiles = _storedShowDotfiles !== null
  ? _storedShowDotfiles === 'true'
  : _legacyShowHidden !== 'false';
G.showHiddenAttr = localStorage.getItem('rhfiles-showHiddenAttr') === 'true';
G.showSystem = localStorage.getItem('rhfiles-showSystem') === 'true';

// A Windows attribute and the dot-prefix convention are judged separately, so
// an entry has to pass all three gates to reach the list.
function entryVisible(entry) {
  if (!entry) return false;
  if (entry.is_hidden && !G.showHiddenAttr) return false;
  if (entry.is_system && !G.showSystem) return false;
  if (entry.is_dot && !G.showDotfiles) return false;
  return true;
}
G.clipboard = null;
function normalizeLayout(layout) {
  const requested = String(layout || 'details').toLowerCase();
  if (requested === 'icons') return 'cards';
  return ['details', 'cards', 'thumbnails', 'columns'].includes(requested) ? requested : 'details';
}

G.layout = normalizeLayout(localStorage.getItem('rhfiles-layout'));
if (localStorage.getItem('rhfiles-layout') === 'icons') {
  localStorage.setItem('rhfiles-layout', 'cards');
}
G.settings = loadSettings();
G.previewOn = G.settings.previewDefaultOpen !== false;
G.dualOn = false;
G.gitCache = {};
G.tagCache = {};
G.groupBy = localStorage.getItem('rhfiles-groupBy') || 'none';
G.showExtensions = true;
G.pipMode = false;
G._7zAvailable = false;

G.lastActivePane = 'left';
G.inspectorTab = 'preview';

G._typeSearch = { str: '', lastQuery: '', visualQuery: '', timer: null, matches: [], matchPos: -1, requestToken: 0, isRight: false };

// --- right pane state ---
G.rp = { id: 100000, path: FS_ROOT, entries: [], sel: new Set(), lastIdx: -1, sortF: "name", sortAsc: true, pinned: false, history: [FS_ROOT], histIdx: 0, _loaded: false };
G.rpTabs = [G.rp];
G.activeRpTab = G.rp.id;
G.nextRpTabId = 100001;
G.rpInitialized = false;
G.windowLabel = null;
G.dragWindowToken = (globalThis.crypto?.randomUUID?.() || (Date.now() + '-' + Math.random()));

const RHFILES_FILE_DRAG_MIME = 'application/x-rhfiles-file-list+json';
const RHFILES_FILE_DRAG_PREFIX = 'RHFILES_FILE_DRAG_V1\n';
G._activeFileDragPayload = null;
G._activeFileDragSourceNode = null;
G._activeFileDragRetainedRoot = null;

function currentFileDragWindowId() {
  return G.windowLabel || G.dragWindowToken;
}

function releaseRhfilesFileDragSource() {
  const retainedRoot = G._activeFileDragRetainedRoot;
  if (retainedRoot?.classList.contains('file-drag-retained')) retainedRoot.remove();
  G._activeFileDragSourceNode = null;
  G._activeFileDragRetainedRoot = null;
}

function rememberRhfilesFileDragSource(sourceNode) {
  releaseRhfilesFileDragSource();
  G._activeFileDragSourceNode = sourceNode?.isConnected ? sourceNode : null;
}

function retainRhfilesFileDragSourceForRender(listId) {
  const source = G._activeFileDragSourceNode;
  if (!source?.isConnected) return false;
  const list = source.closest?.('.file-list');
  // Switching the other pane does not redraw the source list, so the browser's
  // native drag source is already safe and must remain visible there.
  if (!list || list.id !== listId) return true;
  if (G._activeFileDragRetainedRoot?.contains(source)) return true;
  let root = source;
  while (root.parentElement && root.parentElement !== list) root = root.parentElement;
  if (root.parentElement !== list) return false;
  // Do not reparent or clone the source. WebView2 cancels a real HTML drag when
  // its source is moved, even if it is immediately attached elsewhere. The
  // next render keeps this entire direct child untouched and draws the target
  // tab beside it.
  root.classList.add('file-drag-retained');
  root.setAttribute('aria-hidden', 'true');
  G._activeFileDragRetainedRoot = root;
  return true;
}

function clearFileListForRender(list) {
  const retainedRoot = G._activeFileDragRetainedRoot;
  const source = G._activeFileDragSourceNode;
  if (retainedRoot?.parentElement === list && retainedRoot.contains(source)) {
    [...list.children].forEach(child => {
      if (child !== retainedRoot) child.remove();
    });
    return;
  }
  list.replaceChildren();
}

// Use the full provider selection. A visible page or a file extension
// cannot reliably identify all selected folders and files.
function fileDragSummary(entries, indices = entries.keys()) {
  let count = 0, folders = 0, files = 0;
  for (const index of indices) {
    if (index < 0 || index >= entries.length) continue;
    count++;
    const dir = entries[index]?.is_dir;
    if (dir === true) folders++;
    if (dir === false) files++;
  }
  if (count < 2) return '';
  const kind = folders === count ? 'folders' : files === count ? 'files' : 'items';
  return t('dragPreview.' + kind, {count});
}

// Send counts by built-in icon, never names or paths. This keeps the IPC
// payload small even when the native view only has one page of a large list.
function fileDragIcons(entries, indices, icon) {
  const counts = new Map();
  const types = new Map();
  for (const index of indices) {
    if (index < 0 || index >= entries.length) continue;
    const entry = entries[index];
    let kind = 'folder';
    if (!entry?.is_dir) {
      const name = String(entry?.name || '');
      const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
      if (!types.has(ext)) types.set(ext, icon(name, false));
      kind = types.get(ext);
    }
    counts.set(kind, (counts.get(kind) || 0) + 1);
  }
  return [...counts];
}

function buildFileDragGhost(entries) {
  const ghost = document.createElement('div');
  ghost.className = 'file-drag-ghost';
  ghost.setAttribute('aria-label', fileDragSummary(entries));
  const n = entries.length;
  const cols = n <= 5 ? n : n <= 10 ? Math.ceil(n / 2) : Math.ceil(Math.sqrt(n * 1.6));
  const rows = Math.ceil(n / cols);
  const pitch = Math.min(32, 240 / cols, 160 / rows);
  if (pitch >= 10) {
    ghost.style.gridTemplateColumns = 'repeat(' + cols + ', ' + pitch + 'px)';
    for (const entry of entries) {
      const tile = document.createElement('span');
      tile.style.height = pitch + 'px';
      tile.innerHTML = _builtinIcon(typeof entry === 'string' ? {} : entry, false);
      ghost.appendChild(tile);
    }
  } else {
    // A single canvas avoids thousands of DOM nodes for a large selection.
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(pitch * cols * 3);
    canvas.height = Math.ceil(pitch * rows * 3);
    canvas.style.width = pitch * cols + 'px';
    canvas.style.height = pitch * rows + 'px';
    const ctx = canvas.getContext('2d');
    const size = pitch * 3;
    entries.forEach((entry, i) => {
      const x = (i % cols) * size, y = Math.floor(i / cols) * size;
      if (entry?.is_dir) {
        ctx.fillStyle = '#e0a035';
        ctx.fillRect(x + .1*size, y + .18*size, .42*size, .24*size);
        ctx.fillStyle = '#f9c55c';
        ctx.fillRect(x + .1*size, y + .33*size, .8*size, .52*size);
      } else {
        ctx.fillStyle = '#4a90d7';
        ctx.fillRect(x + .2*size, y + .1*size, .6*size, .8*size);
      }
    });
    ghost.appendChild(canvas);
  }
  return ghost;
}

function applyFileDragImage(dataTransfer, entries) {
  if (!dataTransfer || typeof dataTransfer.setDragImage !== 'function') return;
  if (entries.length < 2) return;
  const ghost = buildFileDragGhost(entries);
  // The browser snapshots the element synchronously during dragstart, so it
  // only has to be in the layout for this turn.
  ghost.style.position = 'fixed';
  ghost.style.top = '-1000px';
  ghost.style.left = '-1000px';
  document.body.appendChild(ghost);
  try {
    dataTransfer.setDragImage(ghost, 14, 14);
  } catch (error) {}
  setTimeout(() => ghost.remove(), 0);
}

function setRhfilesFileDragData(dataTransfer, items, isRight, sourceNode, event) {
  if (!dataTransfer) return;
  const byPath = new Map();
  for (const item of items || []) {
    const path = typeof item === 'string' ? item : item?.path;
    if (typeof path === 'string' && path) byPath.set(path, item);
  }
  const dragPayload = {
    kind: 'rhfiles-file-drag',
    sourceWindow: currentFileDragWindowId(),
    sourcePane: isRight ? 'right' : 'left',
    paths: [...byPath.keys()],
  };
  if (!dragPayload.paths.length) return;
  if(typeof nativeFileDrag!=='undefined'&&nativeFileDrag.start(event,dragPayload))return;
  rememberRhfilesFileDragSource(sourceNode);
  if (byPath.size > 1) applyFileDragImage(dataTransfer, [...byPath.values()]);
  G._activeFileDragPayload = dragPayload;
  const payload = JSON.stringify(dragPayload);
  dataTransfer.effectAllowed = 'copyMove';
  try { dataTransfer.setData(RHFILES_FILE_DRAG_MIME, payload); } catch (error) {}
  try { dataTransfer.setData('text/plain', RHFILES_FILE_DRAG_PREFIX + payload); } catch (error) {}
}

function clearRhfilesFileDragSession() {
  G._activeFileDragPayload = null;
  releaseRhfilesFileDragSource();
}

function readRhfilesFileDragData(dataTransfer) {
  if (!dataTransfer) return null;
  let raw = '';
  try { raw = dataTransfer.getData(RHFILES_FILE_DRAG_MIME); } catch (error) {}
  if (!raw) {
    let plain = '';
    try { plain = dataTransfer.getData('text/plain') || ''; } catch (error) {}
    if (plain.startsWith(RHFILES_FILE_DRAG_PREFIX)) {
      raw = plain.slice(RHFILES_FILE_DRAG_PREFIX.length);
    }
  }
  if (!raw && G._activeFileDragPayload?.paths?.length) {
    return {...G._activeFileDragPayload, paths: [...G._activeFileDragPayload.paths]};
  }
  try {
    const payload = JSON.parse(raw);
    if (payload?.kind !== 'rhfiles-file-drag' || !Array.isArray(payload.paths)) return null;
    const paths = payload.paths.filter(path => typeof path === 'string' && path);
    if (!paths.length) return null;
    return {...payload, paths};
  } catch (error) {
    return null;
  }
}

// --- tab helpers ---
function getTab(id) {
  const tid = id !== undefined ? id : G.activeTab;
  return G.tabs.find(t => t.id === tid);
}

function getRightTab(id) {
  const tid = id !== undefined ? id : G.activeRpTab;
  return G.rpTabs.find(tab => tab.id === tid) || G.rpTabs[0];
}

function getActivePaneState() {
  return G.dualOn && G.lastActivePane === 'right' ? G.rp : getTab();
}

// --- utilities ---
function esc(s) { return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }
function escAttr(s) { return String(s).replace(/\\/g,"\\\\").replace(/'/g,"\\'").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

// Keep Windows paths untouched for filesystem operations and clipboard actions,
// but present them with web-style separators. An UNC prefix therefore stays
// visibly doubled: //server/share instead of the misleading /server/share.
function displayPath(path) {
  if(typeof isDevicePath==='function'&&isDevicePath(path))return deviceBrowser.display(path);
  if(typeof networkLocations!=='undefined'&&/^remote:\/\//i.test(String(path)))return networkLocations.display(path);
  if (path === 'home://') return t('nav.home');
  if (IS_MAC) return String(path || '');
  return String(path || '').replace(/\\/g, '/');
}

function decodeFileUriPath(value) {
  const raw = String(value == null ? '' : value);
  if (!/^file:/i.test(raw)) return raw;

  const decode = part => {
    try { return decodeURIComponent(part); } catch (_) { return part; }
  };
  try {
    const uri = new URL(raw);
    if (uri.protocol.toLowerCase() !== 'file:') return raw;
    const host = decode(uri.hostname || '');
    let pathname = decode(uri.pathname || '');
    if (IS_MAC) return host && host.toLowerCase() !== 'localhost' ? 'smb://' + host + pathname : pathname;
    if (host && host.toLowerCase() !== 'localhost') {
      return '\\\\' + host + pathname.replace(/\//g, '\\');
    }
    // Windows file URIs spell drive paths as /C:/path. The leading slash is
    // URI syntax, not part of the filesystem path.
    if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1);
    return pathname.replace(/\//g, '\\');
  } catch (_) {
    // Keep accepting common pasted forms even when they contain an invalid
    // percent escape and cannot be parsed by URL.
    let path = raw.replace(/^file:(?:\/\/\/)?/i, '');
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
    return decode(path).replace(/\//g, '\\');
  }
}

// Address-bar input is forgiving, while filesystem calls remain canonical.
// It accepts file:/// URLs copied from browsers and Windows, and treats any
// run of leading slashes as a single Windows UNC prefix.
function normalizeWindowsPathInput(value) {
  let path = String(value == null ? '' : value).trim();
  if ((path.startsWith('"') && path.endsWith('"')) || (path.startsWith("'") && path.endsWith("'"))) {
    path = path.slice(1, -1).trim();
  }
  if (path === 'home://') return path;
  if(typeof isDevicePath==='function'&&isDevicePath(path))return RHFilesDevicePaths.parse(path).uri;
  if (/^(?:recycle:\/*|shell:RecycleBinFolder)$/i.test(path)) return 'recycle://';
  if (/^recycle:\/\//i.test(path)) return path;
  if (/^ftp:\/\//i.test(path)) return new URL(path).href;
  path = decodeFileUriPath(path);
  if (IS_MAC) {
    if (path === '~') return G.homeDirPath || '/';
    if (path.startsWith('~/')) return (G.homeDirPath || '').replace(/\/+$/, '') + path.slice(1);
    return path;
  }
  path = path.replace(/\//g, '\\');
  if (/^\\{2,}/.test(path)) {
    const rest = path.replace(/^\\+/, '').replace(/\\{2,}/g, '\\');
    return '\\\\' + rest.replace(/\\+$/, '');
  }
  if (/^[A-Za-z]:$/.test(path)) return path + '\\';
  if (/^[A-Za-z]:/.test(path)) return path.replace(/\\{2,}/g, '\\');
  return path;
}

function migrateLegacyKnownFolderPath(path) {
  const normalized = normalizeWindowsPathInput(path);
  if (IS_MAC) return normalized;
  if (!normalized || normalized === 'home://' || !G.knownFolders || !G.homeDirPath) return normalized;
  const names = {
    desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents',
    pictures: 'Pictures', music: 'Music', videos: 'Videos',
  };
  for (const [key, name] of Object.entries(names)) {
    const resolved = G.knownFolders[key];
    const legacy = normalizeWindowsPathInput(G.homeDirPath + '\\' + name);
    if (resolved && normalized.toLowerCase() === legacy.toLowerCase()
        && normalizeWindowsPathInput(resolved).toLowerCase() !== legacy.toLowerCase()) {
      return normalizeWindowsPathInput(resolved);
    }
  }
  return normalized;
}

function uncServerRoot(path) {
  const normalized = normalizeWindowsPathInput(path);
  const match = /^\\\\([^\\]+)\\*$/.exec(normalized);
  return match ? '\\\\' + match[1] : null;
}

async function listPathEntries(path, filter) {
  const normalized = normalizeWindowsPathInput(path);
  const server = uncServerRoot(normalized);
  if (server) return call('list_shares', { server });
  return call('list_dir', { path: normalized, filter: filter || '' });
}

function formatReleasePublishedAt(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (!dayOnly && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const calendar = new Date(value.slice(0,10) + 'T00:00:00Z');
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0,10) !== value.slice(0,10)) return null;
  const date = new Date(dayOnly ? value + 'T00:00:00Z' : value);
  if (!Number.isFinite(date.getTime()) || (dayOnly && date.toISOString().slice(0,10) !== value)) return null;
  const language = typeof _lang !== 'undefined' ? _lang : G.settings.language;
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en', {
    dateStyle:'medium',...(dayOnly ? {timeZone:'UTC'} : {timeStyle:'short'})
  }).format(date);
}

function formatFileDate(timestamp, fallback) {
  const value = Number(timestamp);
  let date = Number.isFinite(value) && value > 0
    ? new Date(value < 100000000000 ? value * 1000 : value)
    : null;
  if (!date && fallback) {
    const text = String(fallback).trim();
    const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(text);
    date = parts
      ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), Number(parts[4] || 0), Number(parts[5] || 0))
      : new Date(text);
  }
  if (!date) return fallback || '';
  if (Number.isNaN(date.getTime())) return fallback || '';
  const pad = part => String(part).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const time = pad(date.getHours()) + ':' + pad(date.getMinutes());
  return _lang === 'zh'
    ? year + '年' + month + '月' + day + '日 ' + time
    : month + '/' + day + '/' + year + ' ' + time;
}

function fmtSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes < 1099511627776) return (bytes / 1073741824).toFixed(1) + " GB";
  return (bytes / 1099511627776).toFixed(1) + " TB";
}

// --- API ---
function normalizeInvokeArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args || {};
  const normalized = {};
  // Explicit camelCase keys win if an older extension supplies both forms.
  Object.entries(args).forEach(([key, value]) => {
    if (!key.includes('_')) normalized[key] = value;
  });
  Object.entries(args).forEach(([key, value]) => {
    if (!key.includes('_')) return;
    const camelKey = key.replace(/_([a-z0-9])/g, (_, letter) => letter.toUpperCase());
    if (!(camelKey in normalized)) normalized[camelKey] = value;
  });
  return normalized;
}

let _invokeFailureLogPending = false;
function logInvokeFailure(command, error) {
  if (!invoke || command === 'log_error' || _invokeFailureLogPending) return;
  _invokeFailureLogPending = true;
  const message = error && typeof error.message === 'string' ? error.message : String(error || 'Unknown IPC error');
  invoke('log_error', {
    message: `IPC ${command}: ${message}`,
    source: 'ipc',
    stack: error?.stack || '',
  }).catch(() => {}).finally(() => { _invokeFailureLogPending = false; });
}

// The 0.1.169 launcher counts a --rhfiles-network-worker process as an
// additional boot even though it never creates a view. A ready window can
// acknowledge its own active generation after that worker exits. Never mark
// an incomplete startup healthy or let an acknowledgement hide an I/O error.
function desktopWorkerRequest(cmd,args) {
  if(cmd==='browse_network'||cmd==='list_shares')return true;
  if(cmd==='network_location')return args?.action==='fs';
  if(!['list_dir','list_dir_batch','path_exists','get_dir_tree','get_file_info','read_text_file'].includes(cmd))return false;
  return /^[\\/]{2}/.test(args?.path||'');
}

async function call(cmd, args) {
  // Virtual locations are not Windows paths. Never forward one to a file,
  // terminal, preview, drop, or shell command (including automation callers).
  const virtual=(value,key='')=>typeof value==='string'?/(?:paths?|director(?:y|ies)|folders?|destination|source|target|dest|parent|cwd|executable)$/i.test(key)&&/^recycle:\/\//i.test(value):Array.isArray(value)?value.some(item=>virtual(item,key)):value&&typeof value==='object'?Object.entries(value).some(([name,item])=>virtual(item,name)):false;
  if(virtual(args)&&!cmd.startsWith('db_')&&!['open_new_window','save_window_state'].includes(cmd))throw Error(typeof recycleText==='function'?recycleText('restoreFirst'):'Restore the item before using filesystem operations');
  if (typeof routeDeviceCommand === 'function') {
    const routed=await routeDeviceCommand(cmd,args||{});if(routed)return routed.value;
  }
  if (typeof routeFtpCommand === 'function') {
    const routed = await routeFtpCommand(cmd, args || {});
    if (routed) return routed.value;
  }
  if (invoke) {
    try {
      if (cmd === 'list_dir' && globalThis.RHFilesDirectory)
        return RHFilesDirectory.decode(await invoke('list_dir_batch', normalizeInvokeArgs(args)));
      return await invoke(cmd, normalizeInvokeArgs(args));
    } catch (error) {
      logInvokeFailure(cmd, error);
      if (String(error).startsWith('ARCHIVE_VOLUME_MISSING|')) {
        throw t('archive.missingVolume', {path:String(error).slice('ARCHIVE_VOLUME_MISSING|'.length)});
      }
      for (const [prefix, key] of [['ARCHIVE_TYPE_CONFLICT|','archive.typeConflict'],['ARCHIVE_SOURCE_CONFLICT|','archive.sourceConflict']]) {
        if (String(error).startsWith(prefix)) throw t(key, {path:String(error).slice(prefix.length)});
      }
      const code = /^\[(timed_out|network_cooldown|network_busy)\]/.exec(String(error));
      if (code) throw `[${code[1]}] ${t('network.' + code[1])}`;
      throw error;
    } finally {
      if(typeof G!=='undefined' && G.startupReady===true &&
          /^Win/i.test(globalThis.navigator?.platform||'') && desktopWorkerRequest(cmd,args) &&
          typeof document!=='undefined' &&
          /\/__rhfiles_cordis\/[0-9a-f]{64}\//.test(document.baseURI)){
        try{await invoke('component_boot_ok',{});}catch{ /* best effort for an already-ready view */ }
      }
    }
  }
  return fallbackCall(cmd, args || {});
}

function parentFolderPath(path) {
  if(typeof isDevicePath==='function'&&isDevicePath(path))return RHFilesDevicePaths.parent(path);
  if (/^(?:ftp|remote):\/\//i.test(path)) {
    const url = new URL(path);
    const parts = url.pathname.replace(/\/+$/, '').split('/');
    parts.pop();
    url.pathname = parts.join('/') || '/';
    return url.href;
  }
  if (IS_MAC) {
    const clean = String(path || '').replace(/\/+$/, '');
    const index = clean.lastIndexOf('/');
    return index <= 0 ? '/' : clean.slice(0, index);
  }
  const normalized = String(path || '').replace(/\//g, '\\');
  if (/^[A-Za-z]:\\$/.test(normalized)) return normalized;
  const clean = normalized.replace(/\\+$/, '');
  const idx = clean.lastIndexOf('\\');
  if (idx === 2 && /^[A-Za-z]:/.test(clean)) return clean.slice(0, 3);
  return idx > 0 ? clean.slice(0, idx) : clean;
}

function isBenignUserCancel(error) {
  const text = String(error || '').toLowerCase();
  return /cancel(?:led)?|canceled|user dismissed|operation aborted|0x800704c7|0x80004004|0x80010108|0x80010111|0x80270000/.test(text);
}

function isSamePathTransferError(error) {
  const text = String(error || '').toLowerCase();
  return /source and destination are the same|same as the source|same file/.test(text);
}

function withTimeout(promise, timeoutMs, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || "Operation timed out")), timeoutMs);
  });
  return Promise.race([Promise.resolve(promise), timeout])
    .finally(() => { if (timer !== null) clearTimeout(timer); });
}

function fallbackCall(cmd, args) {
  const mockFiles = [
    { name:"Documents", path:"C:\\Documents", extension:"", is_dir:true, is_hidden:false, size:0, size_display:"", modified:"2025-12-10 14:22", created:"" },
    { name:"Downloads", path:"C:\\Downloads", extension:"", is_dir:true, is_hidden:false, size:0, size_display:"", modified:"2025-12-09 09:15", created:"" },
    { name:".gitconfig", path:"C:\\.gitconfig", extension:"gitconfig", is_dir:false, is_hidden:false, is_system:false, is_dot:true, size:256, size_display:"256 B", modified:"2025-11-01 08:00", created:"" },
    { name:"file1.txt", path:"C:\\file1.txt", extension:"txt", is_dir:false, is_hidden:false, size:1234, size_display:"1.2 KB", modified:"2025-12-08 18:30", created:"" },
    { name:"image.png", path:"C:\\image.png", extension:"png", is_dir:false, is_hidden:false, size:567890, size_display:"567.9 KB", modified:"2025-11-20 11:45", created:"" },
    { name:"project", path:"C:\\project", extension:"", is_dir:true, is_hidden:false, size:0, size_display:"", modified:"2025-12-07 16:00", created:"" },
    { name:"readme.md", path:"C:\\readme.md", extension:"md", is_dir:false, is_hidden:false, size:2048, size_display:"2.0 KB", modified:"2025-12-10 10:30", created:"" },
    { name:"archive.zip", path:"C:\\archive.zip", extension:"zip", is_dir:false, is_hidden:false, size:1048576, size_display:"1.0 MB", modified:"2025-06-15 08:00", created:"" },
    { name:"config.toml", path:"C:\\config.toml", extension:"toml", is_dir:false, is_hidden:false, size:512, size_display:"512 B", modified:"2025-12-01 20:12", created:"" },
    { name:"src", path:"C:\\src", extension:"", is_dir:true, is_hidden:false, size:0, size_display:"", modified:"2025-12-11 07:44", created:"" },
    { name:"data.json", path:"C:\\data.json", extension:"json", is_dir:false, is_hidden:false, size:32768, size_display:"32.0 KB", modified:"2025-12-05 13:22", created:"" },
    { name:"main.rs", path:"C:\\main.rs", extension:"rs", is_dir:false, is_hidden:false, size:4096, size_display:"4.0 KB", modified:"2025-12-11 09:15", created:"" },
    { name:"video.mp4", path:"C:\\video.mp4", extension:"mp4", is_dir:false, is_hidden:false, size:52428800, size_display:"50.0 MB", modified:"2025-09-05 12:00", created:"" },
  ];
  const mockDrives = [
    { letter:"C:", label:"Windows", free:"45.2 GB free / 256.0 GB", path:"C:\\" },
    { letter:"D:", label:"Data", free:"120.5 GB free / 512.0 GB", path:"D:\\" },
  ];
  switch (cmd) {
    case "list_dir": return mockFiles;
    case "list_shares": {
      const server = uncServerRoot(args.server) || '\\\\winserver';
      return [
        { name:'Public', path:server + '\\Public', extension:'', is_dir:true, is_hidden:false, size:0, size_display:'', modified:'', created:'' },
        { name:'Software', path:server + '\\Software', extension:'', is_dir:true, is_hidden:false, size:0, size_display:'', modified:'', created:'' },
      ];
    }
    case "analyze_disk_usage": return { size:'12M', name:args.path || 'C:\\', children:[
      {size:'7.5M', name:(args.path || 'C:\\').replace(/\\+$/, '') + '\\src', is_dir:true},
      {size:'3.0M', name:(args.path || 'C:\\').replace(/\\+$/, '') + '\\target', is_dir:true},
      {size:'1.5M', name:(args.path || 'C:\\').replace(/\\+$/, '') + '\\README.md', is_dir:false},
    ]};
    case "get_drives": return mockDrives;
    case "parent_path": return "C:\\";
    case "get_dir_tree": return mockFiles.filter(f=>f.is_dir).map(f=>({name:f.name,path:f.path,has_children:true,is_hidden:false,is_system:false,is_dot:false}));
    case "get_env": return args.key==="USERPROFILE"?"C:\\Users\\User":null;
    case "get_known_folders": return {
      home: "C:\\Users\\User",
      desktop: "C:\\Users\\User\\Desktop",
      downloads: "C:\\Users\\User\\Downloads",
      documents: "C:\\Users\\User\\Documents",
      pictures: "C:\\Users\\User\\Pictures",
      music: "C:\\Users\\User\\Music",
      videos: "C:\\Users\\User\\Videos",
    };
    case "read_file_preview": return {preview_type:"text",text_content:"Mock preview content.",image_data:null,size:1024};
    case "git_status": return {};
    case "load_file_tags": return [];
    case "load_all_tags": return {};
    case "get_file_info": return {name:"file.txt",path:"C:\\file.txt",extension:"txt",is_dir:false,size:1024,size_display:"1 KB",modified:"2025-12-10 14:22",created:"2025-11-01 08:00",readonly:false};
    case "folder_size": return 0;
    case "compute_hash": return "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    case "open_terminal": return null;
    case "open_in_windows_explorer": return null;
    case "get_file_icon": return null;
    case "get_new_file_templates": return [
      { name:"Text File", ext:".txt", content:"" },
      { name:"HTML File", ext:".html", content:"<!DOCTYPE html>\n<html>\n<head><title></title></head>\n<body>\n\n</body>\n</html>" },
      { name:"JSON File", ext:".json", content:"{\n  \n}" },
      { name:"Markdown File", ext:".md", content:"# Title\n\n" },
      { name:"JavaScript File", ext:".js", content:"// \n" },
      { name:"CSS File", ext:".css", content:"/* */\n" },
      { name:"Python File", ext:".py", content:"# -*- coding: utf-8 -*-\n\n" },
      { name:"Batch File", ext:".bat", content:"@echo off\n\n" },
    ];
    case "create_new_file": return null;
    case "new_folder": return joinFolderPath(args?.parent || FS_ROOT, String(args?.baseName || '').trim() || defaultNewFolderName());
    case "delete_file": return null;
    case "delete_files": return { deleted:[...(args.paths || [])], errors:[] };
    case "delete_files_permanently": return { deleted:[...(args.paths || [])], errors:[] };
    case "restore_recycled_files": return null;
    case "copy_path_exact": return null;
    case "get_windows_file_clipboard_info": return { sequence:0, hasFiles:false };
    case "set_windows_file_clipboard": return 0;
    case "clear_windows_file_clipboard": return false;
    case "paste_windows_file_clipboard": return { aborted:false, moved:false };
    case "move_path_exact": return null;
    case "move_paths_exact": return null;
    case "path_exists": return false;
    case "get_file_association": return { name:"Unknown" };
    case "run_as_admin": return null;
    case "empty_recycle_bin": return null;
    case "rotate_image": return null;
    case "read_shortcut": return { target:"C:\\target.exe", args:"", work_dir:"" };
    case "detect_ides": return [{ name:"VS Code", path:"code.cmd" }];
    case "open_in_ide": return null;
    case "install_font": return null;
    case "set_wallpaper": return null;
    case "set_file_readonly": return null;
    case "git_branches": return [{ name:"main", is_current:true }, { name:"develop", is_current:false }];
    case "git_checkout": return null;
    case "git_create_branch": return null;
    case "git_init": return null;
    case "git_pull": return "Already up to date.";
    case "git_push": return "Everything up-to-date";
    case "git_commit": return "[main 1234567] committed";
    case "git_revert": return null;
    case "git_log": return [];
    case "vcs_workspace_info": return { kind:null, repo_root:null, branch:null, ahead:0, behind:0, verso_available:false };
    case "open_in_verso": return null;
    case "set_plugin_enabled": return { scope:"app", id:args?.id||"", state:args?.enabled?"active":"disabled", detail:[], toggleable:true };
    case "create_archive": return null;
    case "create_shortcut": return null;
    case "open_new_window": window.open(location.href, '_blank'); return null;
    case "get_window_label": return "main";
    case "save_window_state": return null;
    case "load_window_state": return null;
    case "get_all_window_states": return [];
    case "delete_window_state": return null;
    case "save_current_window_geometry": return null;
    case "restore_window_geometry": return null;
    case "cleanup_stale_windows": return null;
    case "set_window_effect": return null;
    case "quicklook": return null;
    case "check_updates": return { managed:false, isPortable:false, currentVersion:'0.1.0', availableVersion:null, releaseNotes:'', pendingRestart:false };
    case "get_last_update_failure": return null;
    case "get_release_history": return { currentVersion:'0.1.0', source:'bundled', warning:null, releases:[{version:'0.1.0',notesMarkdown:'# RHFiles 0.1.0\n\n- Initial release'}] };
    case "download_update": return null;
    case "apply_update": return null;
    case "db_save_tags": return null;
    case "db_load_tags": return [];
    case "db_load_all_tags": return {};
    case "db_save_layout": return null;
    case "db_load_layout": return null;
    case "db_save_pinned": return null;
    case "db_load_pinned": return [];
    case "db_export_all": return {};
    case "db_import_all": return null;
    case "db_clear_all": return null;
    case "db_add_recent": return null;
    case "db_load_recent": return [];
    case "invoke_context_menu_command": return null;
    case "open_with_program": return null;
    case "get_permissions": return [];
    case "set_permission": return null;
    case "remove_permission": return null;
    case "inherit_permissions": return null;
    case "copy_file_path": return null;
    case "show_open_with_dialog": return null;
    case "compress_with": return null;
    case "share_files": return null;
    case "cancel_operation": return null;
    case "is_everything_available": return false;
    case "open_everything": return null;
    case "list_user_themes": return { directory:"C:\\Users\\User\\AppData\\Roaming\\RHFiles\\themes", themes:[], errors:[] };
    case "open_theme_folder": return "C:\\Users\\User\\AppData\\Roaming\\RHFiles\\themes";
    case "quick_search": return [];
    case "search_recursive": return [];
    case "pinyin_aliases": return (args.names || []).map(() => []);
    case "configure_file_dialog_integration": return {
      enabled: args.explorerEnabled === true || args.fileDialogEnabled === true || !!args.enabled,
      running: args.explorerEnabled === true || args.fileDialogEnabled === true || !!args.enabled,
      pathAvailable: Array.isArray(args.locations) && args.locations.length > 0,
      currentPath: (args.locations || []).find(location => location.active)?.path || args.locations?.[0]?.path || null,
      locationCount: (args.locations || []).length,
      registeredShortcuts: args.shortcuts || [],
      rejectedShortcuts: [],
      explorerEnabled: args.explorerEnabled !== false && (args.explorerEnabled === true || !!args.enabled),
      fileDialogEnabled: args.fileDialogEnabled !== false && (args.fileDialogEnabled === true || !!args.enabled),
      supportedTargets: ["windowsFileDialog", "windowsExplorer"],
    };
    case "get_file_dialog_integration_status": return {
      enabled: false, running: false, pathAvailable: false, currentPath: null,
      locationCount: 0,
      registeredShortcuts: [], rejectedShortcuts: [],
      explorerEnabled: false, fileDialogEnabled: false,
      supportedTargets: ["windowsFileDialog", "windowsExplorer"],
    };
    case "get_file_dialog_picker_state": return {
      enabled: false, targetAvailable: false, targetKind: "", targetPath: null, locale: "en", compact: false, locations: [],
      selectionKind: "", selectedPath: null, selectedName: null, selectedIsDir: false,
      choiceAvailable: false, choiceActive: false, choiceStartFolder: null,
      choiceExtensions: [], choiceAllowMultiple: true, choiceFilterLabel: null,
    };
    case "set_file_dialog_picker_compact": return {
      enabled: false, targetAvailable: false, targetKind: "", targetPath: null, locale: "en",
      compact: !!args.compact, locations: [],
      selectionKind: "", selectedPath: null, selectedName: null, selectedIsDir: false,
      choiceAvailable: false, choiceActive: false, choiceStartFolder: null,
      choiceExtensions: [], choiceAllowMultiple: true, choiceFilterLabel: null,
    };
    case "begin_file_choice_in_rhfiles": return {
      active: true,
      startFolder: args.startFolder || "C:\\",
      extensions: ["png", "jpg"],
      allowMultiple: true,
      filterLabel: "Image Files",
      locale: "en",
    };
    case "get_file_choice_session": return {
      active: false, startFolder: null, extensions: [], allowMultiple: true,
      filterLabel: null, locale: "en",
    };
    case "choose_files_in_file_dialog":
      // Record the hand-off so tests can assert exactly what was delivered.
      window.__rhfilesLastChosenFiles = Array.isArray(args.files) ? args.files.slice() : [];
      return null;
    case "cancel_file_choice": return null;
    case "open_explorer_location_in_rhfiles": return {
      path: args.path || "C:\\", existing: false, pane: null, tabIndex: null, selectPath: null,
    };
    case "disable_file_dialog_integration": return null;
    case "navigate_file_dialog_location": return null;
    case "hide_file_dialog_picker": return null;
    case "detect_ffmpeg": return {
      available: false, path: null, version: null, source: null,
      error: "FFmpeg is not available in the browser test harness",
    };
    case "convert_media": return args.options?.outputPath || null;
    case "device_groups": return { groups: [] };
    case "network_location": return { profiles: [] };
    default: return null;
  }
}

// --- settings persistence ---
function defaultArchiveToolSettings() {
  return {
    '7zip': {
      executable: '',
      arguments: ['a', '-y', '{dest}', '{sources}'],
    },
    bandizip: {
      executable: '',
      arguments: ['c', '-y', '-r', '{dest}', '{sources}'],
    },
    winrar: {
      executable: '',
      arguments: ['a', '-r', '-y', '{dest}', '{sources}'],
    },
  };
}

function normalizeArchiveToolSettings(value) {
  const defaults = defaultArchiveToolSettings();
  const stored = value && typeof value === 'object' ? value : {};
  for (const tool of Object.keys(defaults)) {
    const configured = stored[tool] && typeof stored[tool] === 'object' ? stored[tool] : {};
    const args = Array.isArray(configured.arguments)
      ? configured.arguments.map(argument => String(argument)).filter(argument => argument.length > 0)
      : [];
    defaults[tool] = {
      executable: typeof configured.executable === 'string' ? configured.executable : '',
      arguments: args.length ? args : defaults[tool].arguments,
    };
  }
  return defaults;
}

function loadSettings() {
  const defaults = {
    language: 'en',
    shortcuts: {},
    confirmRecycleDelete: true,
    typeSearchTimeoutMs: 10000,
    noticeDurationMs: 15000,
    previewDefaultOpen: true,
    previewVolume: 100,
    globalSearchEnabled: true,
    imagePreviewMode: 'contain',
    pdfOpenWith: 'rhfiles',
    imageOpenWith: 'rhfiles',
    videoOpenWith: 'rhfiles',
    videoSeekSeconds: 5,
    videoDefaultVolume: 100,
    imageBrowseMode: 'paged',
    dualPaneOrientation: 'vertical',
    iconMode: 'mixed',
    defaultLayout: 'details',
    autoUpdateEnabled: true,
    autoInstallUpdates: false,
    proxyEnabled: false,
    proxyUrl: '',
    deviceDownloadParallelism: 4,
    deviceDownloadRateMiB: 0,
    updateSourceMode: 'cnb',
    updateSourceChoiceVersion: 2,
    cnbUpdateSource: DEFAULT_CNB_UPDATE_SOURCE,
    githubUpdateSource: DEFAULT_GITHUB_UPDATE_SOURCE,
    updateSource: DEFAULT_CNB_UPDATE_SOURCE,
    fileDialogIntegrationEnabled: false,
    fileDialogIntegrationExplorer: false,
    fileDialogIntegrationFileDialog: false,
    ffmpegPath: '',
    archiveTools: defaultArchiveToolSettings(),
  };
  try {
    const s = localStorage.getItem('rhfiles-settings');
    if (!s) return defaults;
    const stored = JSON.parse(s);
    const settings = { ...defaults, ...stored };
    settings.archiveTools = normalizeArchiveToolSettings(stored.archiveTools);
    const storedTimeout = Number(stored.typeSearchTimeoutMs);
    settings.typeSearchTimeoutMs = Number.isFinite(storedTimeout) && storedTimeout >= 0
      ? storedTimeout
      : 10000;
    const storedNotice = Number(stored.noticeDurationMs);
    settings.noticeDurationMs = Number.isFinite(storedNotice) && storedNotice >= 0
      ? storedNotice
      : 15000;
    const storedVolume = Number(stored.previewVolume);
    settings.previewVolume = Number.isFinite(storedVolume)
      ? Math.min(100, Math.max(0, Math.round(storedVolume)))
      : 100;
    const masterEnabled = stored.fileDialogIntegrationEnabled === true;
    if (!Object.prototype.hasOwnProperty.call(stored, 'fileDialogIntegrationExplorer')
      && !Object.prototype.hasOwnProperty.call(stored, 'fileDialogIntegrationFileDialog')) {
      settings.fileDialogIntegrationExplorer = masterEnabled;
      settings.fileDialogIntegrationFileDialog = masterEnabled;
    } else {
      settings.fileDialogIntegrationExplorer = stored.fileDialogIntegrationExplorer === true;
      settings.fileDialogIntegrationFileDialog = stored.fileDialogIntegrationFileDialog === true;
    }
    settings.fileDialogIntegrationEnabled = settings.fileDialogIntegrationExplorer || settings.fileDialogIntegrationFileDialog;
    const legacySource = String(stored.updateSource || '').trim();
    if (!stored.updateSourceMode && legacySource) {
      if (/^https:\/\/cnb\.cool\//i.test(legacySource)) {
        settings.updateSourceMode = 'cnb';
        settings.cnbUpdateSource = legacySource;
      } else if (/^https?:\/\/github\.com\//i.test(legacySource)) {
        settings.updateSourceMode = 'github';
        settings.githubUpdateSource = legacySource;
      } else {
        settings.updateSourceMode = 'cnb';
      }
    }
    if (!['cnb','github'].includes(settings.updateSourceMode)) settings.updateSourceMode = 'cnb';
    // Retire Gitee/home-server sources without enabling disabled checks.
    // A subsequent explicit GitHub choice remains unchanged.
    if (!stored.updateSourceChoiceVersion && settings.updateSourceMode === 'github'
      && String(settings.githubUpdateSource || '').replace(/\/+$/, '').toLowerCase() === DEFAULT_GITHUB_UPDATE_SOURCE.toLowerCase()) {
      settings.updateSourceMode = 'cnb';
    }
    settings.updateSourceChoiceVersion = 2;
    settings.cnbUpdateSource = String(settings.cnbUpdateSource || '').trim() || DEFAULT_CNB_UPDATE_SOURCE;
    settings.githubUpdateSource = String(settings.githubUpdateSource || '').trim() || DEFAULT_GITHUB_UPDATE_SOURCE;
    delete settings.giteeUpdateSource;
    delete settings.serverUpdateSource;
    settings.updateSource = settings.updateSourceMode === 'github' ? settings.githubUpdateSource : settings.cnbUpdateSource;
    // Persist retirement immediately, including after importing an old backup.
    // A storage write failure must not discard otherwise valid user settings.
    if (stored.updateSourceChoiceVersion !== 2 || 'serverUpdateSource' in stored || 'giteeUpdateSource' in stored) {
      try { localStorage.setItem('rhfiles-settings', JSON.stringify(settings)); } catch (_) {}
    }
    return settings;
  } catch (e) { return defaults; }
}
function saveSettings() {
  localStorage.setItem('rhfiles-settings', JSON.stringify(G.settings));
}

// --- tab persistence ---
function saveTabState() {
  try {
    const listEl = document.getElementById("file-list");
    const state = {
      activeTab: G.activeTab,
      tabs: G.tabs.map(t => ({
        id: t.id,
        path: t.path,
        selPaths: [...(t.sel || [])].map(i => t.entries[i]?.path).filter(Boolean),
        scrollTop: listEl && t.id === G.activeTab ? listEl.scrollTop : (t._savedState?.scrollTop || 0),
        sortF: t.sortF,
        sortAsc: t.sortAsc,
        pinned: t.pinned === true,
      })),
      activeRpTab: G.activeRpTab,
      rightTabs: (G.rpTabs || []).map(t => ({
        id: t.id,
        path: t.path,
        sortF: t.sortF,
        sortAsc: t.sortAsc,
        pinned: t.pinned === true,
      })),
    };
    localStorage.setItem('rhfiles-tabs', JSON.stringify(state));
  } catch (e) {}
}
function loadTabState() {
  try {
    const s = localStorage.getItem('rhfiles-tabs');
    if (!s) return null;
    return JSON.parse(s);
  } catch (e) { return null; }
}

// --- file watching ---
G._watchSnapshot = null;
G._watchTimer = null;
G._watchTauriUnlisten = null;
G._watchDebounce = null;
function startFileWatch() {
  stopFileWatch();
  const listen = window.__TAURI_INTERNALS__?.event?.listen || window.__TAURI__?.event?.listen;
  if (listen) {
    listen("fs-change", event => {
      const payload = event?.payload || {};
      if (payload.originWindow && payload.originWindow === currentFileDragWindowId()) return;
      const changedPaths = Array.isArray(payload.paths)
        ? payload.paths.map(path => windowsPathKey(String(path).replace(/[\\/]+$/, '')))
        : [];
      const isAffected = path => {
        if (!changedPaths.length) return true;
        return changedPaths.includes(windowsPathKey(String(path).replace(/[\\/]+$/, '')));
      };
      if (G._watchDebounce) clearTimeout(G._watchDebounce);
      const contexts = [[getTab(), false], ...(G.dualOn ? [[G.rp, true]] : [])].map(([pane,isRight]) => ({
        pane, isRight, path:pane?.path, archiveToken:pane?._archiveToken || 0,
        navigationToken:isRight ? _rpNavigationToken : _navigationToken,
      }));
      G._watchDebounce = setTimeout(async () => {
        const refreshes = [];
        for (const {pane,isRight,path,archiveToken,navigationToken} of contexts) {
          if (!path || typeof isDevicePath==='function'&&isDevicePath(path) || G.searchActive || pane !== (isRight ? G.rp : getTab()) || pane.path !== path ||
              pane.archivePath || pane._archiveOpening || (pane._archiveToken || 0) !== archiveToken ||
              navigationToken !== (isRight ? _rpNavigationToken : _navigationToken) || !isAffected(path)) continue;
          refreshes.push(_refreshTabInBackground(pane, isRight));
        }
        try {
          await Promise.allSettled(refreshes);
        } finally {
          G._watchDebounce = null;
        }
      }, 300);
    }).then(unlisten => { G._watchTauriUnlisten = unlisten; }).catch(() => {});
  }
  const snapshots = new WeakMap();
  let polling = false;
  G._watchTimer = setInterval(async () => {
    if (document.hidden || polling || G.searchActive) return;
    polling = true;
    const pairs = [[getTab(), false], ...(G.dualOn ? [[G.rp, true]] : [])];
    try {
      await Promise.allSettled(pairs.map(async ([pane, isRight]) => {
        if (!pane?.path || pane.path === 'home://' || /^recycle:\/\//i.test(pane.path) || typeof isDevicePath==='function'&&isDevicePath(pane.path) || pane.archivePath || pane._archiveOpening) return;
        const path = pane.path;
        const archiveToken = pane._archiveToken || 0;
        const token = isRight ? _rpNavigationToken : _navigationToken;
        const entries = await listPathEntries(path, '');
        if (pane.path !== path || pane !== (isRight ? G.rp : getTab()) || pane.archivePath || pane._archiveOpening ||
            archiveToken !== (pane._archiveToken || 0) ||
            token !== (isRight ? _rpNavigationToken : _navigationToken)) return;
        const snapshot = JSON.stringify(entries.map(e =>
          [e.path, e.name, e.size, e.modified_ts, e.modified, e.is_dir]).sort((a,b) =>
          String(a[0]).localeCompare(String(b[0]))));
        const previous = snapshots.get(pane);
        snapshots.set(pane, {path, snapshot});
        if (previous?.path === path && previous.snapshot !== snapshot) {
          await _refreshTabInBackground(pane, isRight);
        }
      }));
    } finally { polling = false; }
  }, 2000);
}
function stopFileWatch() {
  if (G._watchDebounce) { clearTimeout(G._watchDebounce); G._watchDebounce = null; }
  if (G._watchTimer) { clearInterval(G._watchTimer); G._watchTimer = null; }
  if (G._watchTauriUnlisten) { G._watchTauriUnlisten(); G._watchTauriUnlisten = null; }
}

let _recentRefreshTimer = null;
function addRecentFile(path, name, isDir, ext) {
  call("db_add_recent", {
    path,
    name,
    isDir: !!isDir,
    ext: ext || "",
  }).catch(() => {});
  if (!_recentRefreshTimer) {
    _recentRefreshTimer = setTimeout(() => {
      _recentRefreshTimer = null;
      if (typeof loadRecentList === 'function') loadRecentList();
    }, 3000);
  }
}
