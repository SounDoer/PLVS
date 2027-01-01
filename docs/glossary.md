# PLVS — Glossary

The user-facing terms PLVS uses, what each one means, and the one Chinese form a core concept
takes in subtitles and voice-over. The English term is the label the app shows; when this file and
the UI disagree, the UI on `main` wins and this file is corrected.

## Rules

- A new user-visible concept gets its term here in the same commit that adds the label. Reuse an
  existing term before inventing a synonym; the **Avoid** column lists words that have been used
  for the same thing and should not come back.
- English labels follow the Title Case convention in `AGENTS.md`.
- A term takes a Chinese form when it names something the user works with at the application
  level: a concept, a menu, a window option, an action. Measurement names and a panel's own display
  options stay English: panel names, readings, panel modes such as Polar Sample, and Panel Settings
  options such as Decay, Smoothing or Frequency Linking.
- This list grows with the videos. Before scripting one, check every term it uses against this file
  and add the missing ones under the rule above.
- Subtitles and voice-over both use the **Chinese** column. The first time a term appears in a
  video, the subtitle adds the English label in brackets, for example 预设（Preset）, because the
  interface on screen stays English. Later appearances use the Chinese alone.
- Terms in [Kept in English](#kept-in-english) are never translated, in subtitles or voice-over;
  their **Chinese** cell repeats the English term.

## Core concepts

| Term                        | Meaning                                                                                                      | Chinese            | Avoid                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------ | --------------------------- |
| Workbench                   | One running PLVS measurement unit with its own Source, Workspace and measurement; several can run            | 工作台             | window, instance (CLI only) |
| Main Workbench              | The Workbench that owns application-wide work such as updates                                                | 主工作台           |                             |
| New Workbench               | Tray action that opens another Workbench                                                                     | 新建工作台         |                             |
| Locate                      | Tray action that reveals and briefly outlines the selected Workbench                                         | 定位               |                             |
| Workspace                   | The panels in the window, their arrangement and each panel's settings                                        | 工作区             | layout                      |
| Preset                      | A saved Workspace that can be switched back to                                                               | 预设               | scene, saved layout         |
| Add Preset                  | Saves the current layout as a new Preset                                                                     | 添加预设           |                             |
| Update Preset               | Overwrites a saved Preset with the current Workspace                                                         | 更新预设           |                             |
| PLVS Default                | The name of both the initial Preset and the initial Loudness Profile                                         | PLVS 默认          |                             |
| Panel                       | One meter placed in the Workspace; the same meter can be added more than once                                | 面板               | module                      |
| Pin Panel Size              | Locks a panel at its current size                                                                            | 固定面板大小       |                             |
| Fullscreen                  | Fills the Workspace with one panel                                                                           | 全屏               |                             |
| Unpin and Add               | Releases the indicated panel size lock and adds the selected panel                                           | 取消固定并添加     |                             |
| Close Panel                 | Closes the Workspace panel and all its tabs                                                                  | 关闭面板           |                             |
| Panels                      | The toolbar menu that adds, renames and removes panels                                                       | 面板菜单           | Modules                     |
| Add Panel                   | Adds a meter to the Workspace or the Dock                                                                    | 添加面板           |                             |
| Reset Layout                | Restores the default panels, layout, and panel settings                                                      | 重置布局           |                             |
| Panel Settings              | A panel's own analysis and display options                                                                   | 面板设置           |                             |
| Split                       | Dividing the Workspace into side-by-side or stacked panels by dragging a panel to an edge                    | 分屏               |                             |
| Tab                         | A panel dropped onto another panel's title, sharing its space                                                | 标签页             |                             |
| Source                      | What PLVS measures: system playback, a physical input, an application, or a file                             | 信号源             | device, input               |
| Restore History             | Rebuild released File browsing history using the original source, track and analysis conditions              | 恢复浏览历史       |                             |
| Choose Track                | Select one audio track for a queued File import; shares its Chinese form with Select Audio Track             | 选择音轨           |                             |
| Cancel Batch                | Stop a File import batch and cancel its pending work                                                         | 取消批量分析       |                             |
| Resume Batch                | Restart interrupted and pending File imports in queue order                                                  | 继续批量分析       |                             |
| Add to Queue                | Append a File import to the current analysis queue                                                           | 加入队列           |                             |
| Select Audio Track          | The picker shown when opening a file containing more than one audio track                                    | 选择音轨           |                             |
| Summary Metrics             | The whole-file readings selected for the File Summary region                                                 | 摘要指标           |                             |
| Clear All Files             | Remove all File list entries and analysis results after confirmation                                         | 清空文件列表       |                             |
| Export Statistics           | Write selected successful File results and their Profile evaluations to one CSV                              | 导出统计数据       |                             |
| Sources                     | The toolbar menu that chooses the Source, in the window and in the Dock                                      | 信号源菜单         | Device                      |
| Channels                    | The part of Sources that shows the channel count, layout and roles, and changes them in Live                 | 声道设置           |                             |
| Mix                         | A saved Source that routes selected inputs and applications or a playback device for measurement             | 混合信号源         |                             |
| Mixes                       | The group in Sources that lists saved Mixes                                                                  | 混合信号源         |                             |
| Add Mix                     | Opens the editor for a new Mix                                                                               | 添加混合信号源     |                             |
| Mix Format                  | The channel layout that a Mix produces for measurement                                                       | 混合格式           |                             |
| Follow Output               | The Mix Format choice that follows the selected or system default playback device                            | 跟随输出           |                             |
| Routing                     | Assignment of source channels to destinations within a Mix                                                   | 路由               |                             |
| Per-Channel Settings        | Inline Mix dropdowns for setting a destination for each source channel                                       | 逐声道设置         |                             |
| Automatic                   | The Source that follows the default system output                                                            | 自动               |                             |
| Live                        | Metering the current signal as it arrives                                                                    | 实时               |                             |
| Snapshot                    | Every meter frozen at one moment chosen from history; capture continues behind it                            | 快照               | inspect mode, freeze        |
| Return to Live              | Leaves a Snapshot and shows the current readings again                                                       | 返回实时           |                             |
| History                     | The retained past of a Live measurement that history charts scroll through                                   | 历史               |                             |
| History Length              | Live review duration (Off, 10, 30, 60, 120 or 240 minutes)                                                   | 历史时长           | retention                   |
| Layout Source               | How the report obtained the channel mapping used for loudness calculation                                    | 布局来源           |                             |
| Not Applicable              | A Profile metric excluded from the whole-file verdict                                                        | 不适用             |                             |
| File Mode                   | Measuring a local audio file instead of a live Source                                                        | 文件模式           |                             |
| Files                       | The File Summary menu that switches, reanalyzes, exports and removes files                                   | 文件菜单           |                             |
| Reanalyze                   | Analyzes a file again with the current settings and replaces its result                                      | 重新分析           |                             |
| File Summary                | The row above the panels with the file details and its whole-file readings                                   | 文件摘要           |                             |
| File Info                   | The details opened from the metadata below the file name; the name used in the user guide                    | 文件信息           |                             |
| Scrubbing                   | Moving through a file's timeline so every panel shows that position                                          | 拖动定位           | seeking                     |
| Start / Stop                | Stop pauses Live capture; Start resumes it and continues the stopped measurement                             | 开始 / 停止        |                             |
| Stopping…                   | Live capture is waiting for native shutdown                                                                  | 正在停止…          |                             |
| Clear                       | Discards the current measurement data and begins a fresh measurement                                         | 清空               | reset                       |
| Clear Measurement           | The Audio Dropped action that runs the same measurement reset as Clear                                       | 清空测量           |                             |
| Dismiss                     | Quiets a status warning and keeps its details and measurement available                                      | 收起               |                             |
| Dismissed                   | Status label for a warning the user has dismissed                                                            | 已收起             |                             |
| Loudness Profile            | A set of reference lines and warning thresholds for a delivery target                                        | 响度配置           | target, spec                |
| Dialogue Detection          | The on-device voice detector that Dialogue-Gated Loudness readouts depend on                                 | 对白检测           |                             |
| Live Dialogue Detection     | Enables speech detection during Live measurement                                                             | 实时对白检测       |                             |
| Dialogue Detector           | Selects the speech detection engine shared by Live and File                                                  | 对白检测器         |                             |
| Troubleshooting             | Status link that opens the relevant troubleshooting topic in the user guide                                  | 故障排查           |                             |
| Status Notices              | The toolbar entry that lists current measurement warnings, errors and update state                           | 状态提示           | notifications               |
| Audio Dropped               | The warning that some audio did not reach the analyzer                                                       | 音频丢失           |                             |
| Possible Audio Interruption | The Windows warning that the audio stream reported a break and some audio may be missing                     | 音频可能中断       |                             |
| Measurement Restarted       | Live started a fresh measurement after capture recovered or the default output changed                       | 测量已重新开始     |                             |
| Source Disconnected         | The warning shown when a selected audio device disconnects during Live capture                               | 信号源已断开       |                             |
| Stopped for System Sleep    | Status shown when Live stopped because the computer went to sleep                                            | 已因系统睡眠停止   |                             |
| Mix Source Unavailable      | The warning shown while an application or device in a Mix cannot be measured                                 | 混合信号源暂不可用 |                             |
| Incomplete Mix Measurement  | The warning that the current measurement includes intervals with unavailable Mix sources                     | 混合测量不完整     |                             |
| Toolbar                     | The row of controls along the top of the window: Start, Clear, Sources and the menus                         | 工具栏             |                             |
| Tray                        | The PLVS icon and menu in the system tray or the macOS menu bar                                              | 系统托盘           |                             |
| Footer                      | The bar along the bottom of the window showing the current Source, Loudness Profile and Preset               | 底栏               |                             |
| Dock                        | A slim, always-on-top meter strip parked at the top or bottom edge of the screen                             | Dock               |                             |
| Views                       | The toolbar menu for window presentation: Always on Top, Hide Window Frame, opacity, Dock placement          | 视图               | Focus View (CLI only)       |
| Reset View Settings         | Restores the normal window's display settings                                                                | 重置视图设置       |                             |
| Always on Top               | Keeps the PLVS window above other windows                                                                    | 窗口置顶           | pin                         |
| Hide Panel Headers          | Hides each panel's title, tabs and action row                                                                | 隐藏面板标题栏     | compact panels              |
| Hide Axes & Labels          | Hides chart scales and channel and mode labels; readings stay visible                                        | 隐藏坐标轴与标签   |                             |
| Hide Window Frame           | Removes the system title bar and window frame                                                                | 隐藏窗口边框       | Hide Chrome, borderless     |
| Auto-hide Controls          | Hides the toolbar and footer until the pointer reaches their edge of the window                              | 自动隐藏控件       |                             |
| Surface Opacity             | Transparency of Workspace and panel fills, or of the Dock strip; text and data stay opaque                   | 背景不透明度       |                             |
| Glass                       | The translucent macOS window material                                                                        | 毛玻璃             |                             |
| Reserve Space               | Keeps other windows from covering the Dock strip by reserving its screen edge                                | 预留屏幕空间       |                             |
| Above Full Screen           | Keeps the Dock strip above full-screen windows instead of stepping aside like the taskbar                    | 全屏时置顶         |                             |
| Theme                       | The colours of the interface and of every meter                                                              | 主题               | skin                        |
| Theme Preview               | Shows a Theme on sample meters and controls while it is edited                                               | 主题预览           |                             |
| Theme Colors                | Core and palette swatches available to copy in the color picker                                              | 主题色板           |                             |
| Modified                    | Theme roles with a fixed color or an explicit reference                                                      | 已修改             |                             |
| Original                    | Theme as it was when the editor opened                                                                       | 原始主题           |                             |
| Visual Review               | Advisory checks for Theme readability and color separation                                                   | 视觉检查           |                             |
| Complete Setup              | Backup of the current Workbench configuration and shared Library                                             | 完整配置           |                             |
| Import and Restart          | Applies the reviewed backup and restarts PLVS                                                                | 导入并重启         |                             |
| Keep Current                | Keeps a collection that an older backup did not include                                                      | 保留现有内容       |                             |
| Replace…                    | Assigns an available source to an unavailable Mix member and keeps its routing                               | 替换…              |                             |
| Library                     | The saved Loudness Profiles, Presets, Themes and Mixes shared by every Workbench                             | 资料库             |                             |
| Saved Items                 | The Settings section for exporting and importing Loudness Profiles, Presets and Themes from the Library      | 已保存条目         |                             |
| Selected                    | Count of Items explicitly checked for export across all categories                                           | 已选择             |                             |
| Sharesets                   | The website where users share Themes, Presets and Loudness Profiles                                          | Sharesets          |                             |
| Item                        | One Loudness Profile, Preset or Theme, saved locally or shared on Sharesets                                  | 条目               | project                     |
| Quick Tour                  | The ten-step introduction offered after first launch and from Settings                                       | 快速导览           | onboarding, tutorial        |
| Settings                    | Application preferences                                                                                      | 设置               |                             |
| Interface Size              | Scales the whole interface                                                                                   | 界面大小           |                             |
| Close Behavior              | The Settings option for what closing the window does: ask, minimize to the tray or quit                      | 关闭行为           |                             |
| Close Action                | The action to take when confirming the current window close                                                  | 关闭操作           |                             |
| Remember This Choice        | Saves the selected Close Action as the default for future window closes                                      | 记住此选择         |                             |
| Portable                    | The Windows ZIP package that runs without installation                                                       | 便携版             |                             |
| Welcome to PLVS             | The first-launch choice of appearance, interface size, updates, and crash-report prompting                   | 欢迎使用 PLVS      |                             |
| Auto Check for Updates      | The Settings option that checks for updates at startup and every 12 hours                                    | 自动检查更新       |                             |
| Auto Download Updates       | The Settings option that downloads and verifies an update in the background                                  | 自动下载更新       |                             |
| Ask to Send Crash Reports   | The option to ask for permission to send a saved report after a crash                                        | 发送崩溃报告前询问 |                             |
| MCP Setup                   | The Agent Control entry a chat app needs to use PLVS through MCP, shown for copying                          | MCP 设置           | connector, plugin           |
| Desktop Display             | PLVS on the computer running the Workbench; labels shorten it to Desktop, as in Follow Desktop               | 桌面端             |                             |
| Remote Display              | A paired iPhone or iPad showing a Workbench over Wi-Fi or USB, and the Settings section that enables sharing | 远程显示屏         |                             |
| Web Display                 | An optional read-only browser view of a Workbench on a trusted local network                                 | 网页显示屏         |                             |
| Hardware Display            | The metering screen PLVS drives over USB, and the Settings section that turns it on                          | 硬件显示屏         | device, monitor, screen     |
| PLVS Remote                 | The iPhone and iPad app that connects as a Remote Display                                                    | PLVS Remote        |                             |
| Pending…                    | PLVS Remote is waiting for the Workbench to respond to a Live action                                         | 等待响应           |                             |
| Refused                     | The Workbench declined a Live action from PLVS Remote                                                        | 操作被拒绝         |                             |
| No Reply                    | PLVS Remote did not receive an action result before the timeout                                              | 未收到响应         |                             |
| Follow Desktop              | Mirrors the selected Workbench's layout and Loudness Profile on a paired display or Hardware Display         | 跟随桌面端         |                             |
| Paired Desktops             | Computers remembered by PLVS Remote                                                                          | 已配对的电脑       |                             |
| Pair Using USB              | Pairs another computer over a data cable                                                                     | 使用 USB 配对      |                             |
| Rename Desktop              | Changes a computer’s local name in PLVS Remote                                                               | 重命名电脑         |                             |
| Last Used                   | Most recently connected computer in PLVS Remote                                                              | 上次使用           |                             |
| Pair Using QR Code          | Opens a single-use invitation for PLVS Remote                                                                | 扫码配对           |                             |
| Remote Display Settings     | Opens connection, pairing and device controls for this Workbench                                             | 远程显示屏设置     |                             |
| Enable                      | Starts or stops Remote Display for this Workbench                                                            | 启用               |                             |
| Set Up USB                  | Opens the Windows USB setup or repair guide                                                                  | 设置 USB           |                             |
| Connection                  | Remote Display transport preference for this Workbench                                                       | 连接               |                             |
| Auto                        | Allow USB and Wi-Fi for Remote Display                                                                       | 自动               |                             |
| USB Only                    | Allow Remote Display over a cable only                                                                       | 仅 USB             |                             |
| USB Connection              | Guides cable pairing and driver setup on Windows for Remote Display                                          | USB 连接           |                             |
| Open Windows Update         | Opens Windows Settings to check for driver updates                                                           | 打开 Windows 更新  |                             |
| Download Size               | Estimated amount to download for Windows USB setup                                                           | 下载大小           |                             |
| Set Up USB Connection       | Native confirmation for installing Apple Mobile Device Support on Windows                                    | 设置 USB 连接      |                             |
| Ready                       | Remote Display can offer a QR code and has no paired devices yet                                             | 已就绪             |                             |
| Connecting                  | Remote Display is checking for a local network                                                               | 正在连接           |                             |
| Offline                     | An assigned Remote Display is disconnected                                                                   | 离线               |                             |
| Other Workbench             | A paired device assigned to another Workbench on this computer                                               | 其他工作台         |                             |
| Unassigned                  | A paired device waiting for a Workbench assignment                                                           | 未分配             |                             |
| Rename Device               | Sets a local label for a paired Remote                                                                       | 重命名设备         |                             |
| Connected                   | Number of Remote devices connected to this Workbench                                                         | 已连接             |                             |
| Forget Device               | Revokes the paired device's access on all supported connections                                              | 忘记设备           |                             |
| Forget Desktop              | Removes the saved desktop pairing from PLVS Remote                                                           | 忘记桌面端         |                             |
| Enlarge Panel               | Gives one panel the Web Display Workspace without changing the Workbench                                     | 放大面板           |                             |
| Enter Fullscreen            | Expands the whole Web Display page on supported browsers                                                     | 进入全屏           |                             |
| Exit Fullscreen             | Returns Web Display to the browser window                                                                    | 退出全屏           |                             |
| Viewer Limit Reached        | All four viewer slots on the shared Workbench are occupied                                                   | 观看人数已满       |                             |
| Sharing Ended               | The Workbench stopped the current Web Display session                                                        | 分享已结束         |                             |
| Connection Lost             | A Web Display viewer lost the stream and is trying to reconnect                                              | 连接中断           |                             |
| Unable to Join              | The browser could not join the shared Workbench                                                              | 无法加入           |                             |
| Incomplete Link             | The Web Display invitation is missing or malformed                                                           | 链接不完整         |                             |
| Restore Layout              | Returns a Web Display viewer to the shared layout after enlarging a panel                                    | 恢复布局           |                             |
| Show QR Code                | Opens the QR code for the current Web Display invitation                                                     | 显示二维码         |                             |
| Stop Sharing                | Disconnects all Web Display viewers and invalidates the current link                                         | 停止分享           |                             |
| Unsaved Layout              | Layout retained on the hardware screen after its saved Preset was deleted                                    | 未保存的布局       |                             |
| Display                     | The Hardware Display Settings row for controlling the backlight                                              | 显示屏             | Screen                      |
| Turn Display Off            | Switches off the Hardware Display backlight while the USB connection stays active                            | 熄灭显示屏         | Turn Screen Off             |
| Wake Display                | Switches the Hardware Display backlight on again                                                             | 唤醒显示屏         | Wake Screen                 |
| Device                      | The selector in Hardware Display Settings for the connected or remembered USB display                        | 设备               | Display                     |
| Install Firmware            | Confirms an update to the selected USB display only                                                          | 安装固件           |                             |
| Downloading Firmware…       | Shows progress as PLVS downloads the firmware package                                                        | 正在下载固件…      |                             |
| Updating Firmware…          | Shows progress as PLVS writes firmware to the selected display                                               | 正在更新固件…      |                             |
| Restarting…                 | The display is restarting and PLVS is waiting to verify its version                                          | 正在重启…          |                             |
| Firmware Check Failed       | PLVS could not check the catalog or read saved firmware information                                          | 固件检查失败       |                             |
| Firmware Download Failed    | PLVS could not download or prepare a firmware package                                                        | 固件下载失败       |                             |
| Firmware Update Failed      | Installation or the subsequent restart check failed                                                          | 固件更新失败       |                             |
| Firmware Cache Error        | PLVS could not finish managing saved firmware files                                                          | 固件缓存错误       |                             |
| Saved Update Ready          | An earlier verified download remains available for review                                                    | 已保存的更新已就绪 |                             |
| PLVS Firmware Update        | Shows changes and the exact display that will receive the update                                             | PLVS 固件更新      |                             |
| PLVS Firmware Dev           | Development build of PLVS Firmware, independent of the desktop identity                                      | PLVS 开发版固件    |                             |
| PLVS Firmware               | The software running on a supported Hardware Display                                                         | PLVS 固件          | PLVS Display Firmware       |
| Firmware                    | The Settings row for checking and installing PLVS Firmware                                                   | 固件               |                             |
| View Update                 | The Settings action that opens the available or downloaded update's details                                  | 查看更新           |                             |
| View Update Details         | Opens the release notes, download progress and installation for an update                                    | 查看更新详情       |                             |
| What’s New                  | Update details heading showing the release notes range                                                       | 更新内容           |                             |
| Update and Restart          | Installs a ready update after confirmation and reopens PLVS                                                  | 更新并重启         |                             |
| Restart Required            | Status notice for a saved configuration waiting for PLVS to restart                                          | 需要重启           |                             |
| Channel Layout Inferred     | Notice for a layout PLVS chose from the channel count because no usable mapping was available                | 声道布局为推断     |                             |
| Channel Layout Unknown      | The warning that PLVS cannot identify the channel layout                                                     | 声道布局未知       |                             |
| Open Channels               | Opens the Live channel layout and roles in Sources from a Status notice                                      | 打开声道设置       |                             |
| Source Layout               | The channel layout reported for the selected audio track in File Info                                        | 源声道布局         |                             |
| Calculation Layout          | The channel layout used for loudness calculation in File Info                                                | 计算声道布局       |                             |
| Unspecified                 | File Info value when the selected audio track reports no layout                                              | 未指定             |                             |
| Restart PLVS                | Reopens PLVS to finish applying a saved configuration                                                        | 重启 PLVS          |                             |
| Skip This Time              | Declines the update offer for this launch and keeps the downloaded package                                   | 本次跳过           |                             |

**Selected Application Unavailable**（所选应用暂不可用） appears in Sources, the Tray and Status
when the selected application cannot currently be captured.

## Panels

Panel names are kept in English, in subtitles and voice-over: they are the names on screen, and
translating some of them but not others reads as inconsistent.

| Term          | Meaning                                                              |
| ------------- | -------------------------------------------------------------------- |
| Level Meter   | Per-channel level bars                                               |
| Loudness      | Momentary and Short-term loudness history                            |
| Stats         | Configurable numeric readouts                                        |
| Spectrum      | FFT-based real-time analyzer                                         |
| Spectrogram   | Time-frequency history                                               |
| Vectorscope   | Phase and correlation of a channel pair                              |
| Stereo Map    | Stereo image across the frequency spectrum                           |
| Spatial Scope | Balance and frequency distribution of the monitored speaker channels |
| Waveform      | Per-channel amplitude envelope over the session history              |

**Amplitude Range** sets the peak level at each edge of a Waveform channel in dBFS.

**Top** and **3D** are the two projections in Spatial Scope. **Frequency Bands** shows the spectrum on each spoke. **Energy Centers** shows each bed’s energy-weighted marker.

## Readings

Readings are kept in English, in subtitles and voice-over, like panel names: they are the labels on
screen, and the abbreviations on compact surfaces only make sense against the English term.

| Term                       | Meaning                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| Integrated                 | Loudness of the whole measurement, gated per BS.1770                                                   |
| Momentary                  | Loudness over a 400 ms window                                                                          |
| Momentary Max              | Highest Momentary loudness in the measurement                                                          |
| Short-term                 | Loudness over a 3 s window                                                                             |
| Short-term Max             | Highest Short-term loudness in the measurement                                                         |
| Loudness Range             | Spread of Short-term loudness across the measurement (LRA); in Loudness Panel Settings, the axis range |
| Short-term Dynamics        | True Peak Max relative to current Short-term loudness (PSR)                                            |
| Integrated Dynamics        | True Peak Max relative to Integrated loudness (PLR)                                                    |
| True Peak                  | Inter-sample peak level                                                                                |
| Sample Peak Max            | Highest per-channel sample peak in the measurement, in dBFS                                            |
| True Peak Max              | Highest True Peak in the measurement                                                                   |
| Loudest Range              | Start and end of the loudness window that reached the maximum, shown within the track                  |
| Window End                 | Exclusive end of a measured loudness window, relative to the audio track start                         |
| Before Start               | A corrected True Peak position in the FIR padding before source frame zero                             |
| Peak                       | Sample peak level                                                                                      |
| RMS                        | Root-mean-square level over a 400 ms window                                                            |
| Axis Marker                | Level Meter marker on the value scale                                                                  |
| Readout                    | Level Meter setting that selects the value shown in the numbers                                        |
| Release                    | Speed at which the Sample Peak bar falls, in dB/s                                                      |
| Max Hold                   | Retains recent or cumulative extremes over time in each meter                                          |
| Peak Markers               | Labels prominent peaks on the current Spectrum curve with their frequencies                            |
| Playback Max               | Level Meter readout showing the latest playback max while the bar stays live                           |
| Correlation                | Phase correlation of a channel pair, from −1 to +1                                                     |
| Side/Mid                   | Side energy relative to Mid energy for a channel pair, in dB                                           |
| Channel Pair               | The two channels a stereo panel reads                                                                  |
| Dialogue-Gated Loudness    | The family of readouts based on detected speech                                                        |
| Dialogue Loudness          | BS.1770 loudness over detected dialogue (DL)                                                           |
| Loudness-to-Dialogue Ratio | Programme loudness minus Dialogue Loudness (LDR)                                                       |
| Dialogue Coverage          | Detected dialogue duration as a share of measurement time                                              |
| Dialogue Range             | Variation of dialogue loudness across the measurement                                                  |

Compact surfaces abbreviate readings. The abbreviation always maps to exactly one term above:

| Shown   | Term                       |
| ------- | -------------------------- |
| M       | Momentary                  |
| ST      | Short-term                 |
| I       | Integrated                 |
| M Max   | Momentary Max              |
| ST Max  | Short-term Max             |
| TP Max  | True Peak Max              |
| LRA     | Loudness Range             |
| PSR     | Short-term Dynamics        |
| PLR     | Integrated Dynamics        |
| DL      | Dialogue Loudness          |
| LDR     | Loudness-to-Dialogue Ratio |
| Dlg Cov | Dialogue Coverage          |
| Dlg Rng | Dialogue Range             |
| Corr    | Correlation                |
| S/M     | Side/Mid                   |

## Kept in English

PLVS, PLVS Remote, Dock, every [panel name](#panels) and [reading](#readings), Sharesets, Agent Control, MCP, `plvs-cli`, LUFS, LU, dBFS, dBTP,
FFT, RTA, L/R, M/S, LFE, channel layout names such as 5.1 and 7.1 Wide, speaker role labels such as
Ls and Lc, EBU R 128, ITU-R BS.1770, ATSC A/85, Silero VAD, FireRedVAD, Lissajous.
