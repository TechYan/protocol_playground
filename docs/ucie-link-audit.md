# UCIe 链路分析仪的协议核对

核对日期为 2026-11-24。演示选择单模块 x16、RAW Flit 格式、Streaming 协议，FDI 与 RDI 的数据宽度为 64 B，协商的最高数据率取 16 GT/s。Die 0 是训练的 requester，Die 1 是 responder。事件边界和下列规则可以独立复核。[打开分析仪](https://techyan.github.io/protocol_playground/ucie/link/)

主要依据是 [ucb-bar/ucie](https://github.com/ucb-bar/ucie)（BSD-3-Clause，自称实现 UCIe 3.0）在提交 `a1d31cc` 的源码，以及 UCIe 联盟在 Hot Chips 2023 的公开教程。开源实现只做了源码阅读，没有运行它的测试；状态名、消息名和信号名照搬，时间关系按事件压缩。

| 观察点 | 本页的处理 | 依据 |
| --- | --- | --- |
| 建链总流程 | Stage 0 两侧各自复位；Stage 1 带外检测与初始化；Stage 2 训练参数交换与主带训练；Stage 3 适配层参数交换与 FDI 建立 | 教程协议篇第 45 页 |
| PHY 链路训练 LTSM | Reset → SBINIT → MBINIT → MBTRAIN → LINKINIT → Active，另有 PHYRETRAIN 与 TRAINERROR。MBINIT 分 Param、Cal、RepairClk、RepairVal、ReversalMB、RepairMB；MBTRAIN 分 ValVref、DataVref、SpeedIdle、TxSelfCal、RxClkCal、ValTrainCenter、ValTrainVref、DataTrainCenter1、DataTrainVref、RxDeskew、DataTrainCenter2、LinkSpeed、Repair | 教程协议篇第 50 页；`logphy/utils/Types.scala` 的 LTSMState |
| SBINIT | Die 0 发 0101… 时钟图样，Die 1 检测到后回送。两侧互发 {SBINIT Out of Reset}，直到各自检测到对端的。Die 0 发一次 {SBINIT done req}，Die 1 回 {SBINIT done resp} | `SBInit.scala` |
| 带外请求与应答 | 每个训练子状态由 Die 0 发 req，Die 1 在下一步回 resp。两侧的状态机各自收到对端消息后才前进，所以轨迹里能看到先后差 | `MBInitSM.scala`、`MBTrainSM.scala`、`SidebandMessageEncodings.scala` |
| 主带图样 | RepairClk 在时钟与 Track 上发 16 拍时钟接 8 拍低电平，重复 128 次，数据不驱动。RepairVal 的 VALID 发 VALTRAIN，数据保持低。ReversalMB 与 RepairMB 发每 Lane ID。接收端校准用 VALTRAIN 或 LFSR，由对应的子状态决定 | `MBInitSM.scala` 的注释与 PatternSelect；`MBTrainSM.scala` 各子状态的 patternType |
| 发端与收端发起 | 收端发起：ValVref、DataVref、ValTrainVref、DataTrainVref、RxDeskew。发端发起：ValTrainCenter、DataTrainCenter1、DataTrainCenter2、LinkSpeed 点测试 | `MBTrainSM.scala` 的子状态注释 |
| 速率切换 | SpeedIdle 把主带切到协商速率，之后 pl_speedmode 与 pl_max_speedmode 更新。TxSelfCal 期间发送端重新三态 | `MBTrainSM.scala` 的 sSPEEDIDLE、sTXSELFCAL |
| Adapter 主状态机 | Reset、Active、Active.PMNAK、L1、L2、LinkReset、LinkError、Retrain、Disabled | `AdapterSM.scala`；`interfaces/Types.scala` 的 RDIState、FDIState |
| LinkInit 子状态 | Start → RDI Bringup → Param Exch → FDI Bringup → Done，只在 Reset 内运行 | `AdapterSM.scala` 的 LinkInitState |
| RDI 握手 | 进入 LINKINIT 后 PHY 拉高 pl_inband_pres。适配层发 lp_state_req = Active；PHY 发 pl_clk_req，适配层回 lp_clk_ack；适配层发 lp_wake_req，PHY 回 pl_wake_ack；随后两侧在带外交换 {LinkMgmt RDI Req Active} 与 {Rsp Active} | `RDIController.scala`、`RDIClockHandshakeRequester.scala`、`RDIWakeHandshakeResponder.scala`、`RDIStateMachine.scala` |
| 四相握手的顺序 | 应答不与请求同一步上升；请求撤销后至多一步，应答撤销；stall 没有完全清除时不发 Flit | 上述握手模块注释里的 Clk Handshake Rule 与 Stall Rule。一步代表若干拍 |
| 适配层参数交换 | 两侧各发 {AdvCap.Adapter}，发起方再发 {FinCap.Adapter} | 教程协议篇第 46 页。开源实现在收齐双方 AdvCap 后直接进入 FDI 建立，没有 FinCap |
| FDI 建立 | 适配层拉高 pl_inband_pres 并给出 pl_protocol_vld。协议层把 lp_state_req 由 NOP 改为 Active，适配层据此发出 {LinkMgmt Adapter ReqActive}。适配层向本 die 的协议层发 pl_rx_active_req，收到 lp_rx_active_sts 后回复 {RspActive} | `AdapterSM.scala` 的 FDI_BRINGUP；`ProtocolStateController.scala` |
| 稳态请求电平 | Active 稳态下协议层在 FDI 上保持 NOP，适配层在 RDI 上保持 Active | `ProtocolStateController.scala`、`AdapterSM.scala` |
| 离开 Active | 先在 FDI 上 stall 协议层并撤销 RX 有效，再交换链路管理消息，适配层随后进入 Retrain、LinkReset、Disabled 或 Active.PMNAK。低功耗请求先做适配层握手，再做 PHY 握手 | `AdapterSM.scala` 的 stall 与 RX active 仲裁；教程协议篇第 47 页 |
| RDI / FDI 信号 | 信号名与编码照搬：lp_* 是上层到下层的请求方向，pl_* 是下层到上层 | `RDIInterfaceBundle.scala`、`FDIInterfaceBundle.scala`、`interfaces/Types.scala` |

### 本页合成、开源实现没有直接覆盖的部分

- **Retrain 的触发点。** 页面画成适配层把软件的重训请求经 RDI 交给 PHY（lp_state_req = Retrain），再由 {RDI Req Retrain} 与 {Rsp Retrain} 让两侧 PHY 进入 Retrain。RDI 状态机实现了这次交换，但开源实现的 AdapterSM 只跟随 PHY 的状态，不会主动发出 Retrain 请求；它的重训由软件位或 PHY 内部直接触发。
- **L1 被拒绝。** 开源实现的 AdapterSM 没有 L1 / L2 分支，它的 PHY 对 L1 / L2 请求一律回 PMNAK。页面按教程给出的顺序补上了适配层一级的 {ReqL1} 与 {RspL1}，并让适配层进入状态表里已有的 Active.PMNAK。L1 唤醒与 L2 退出在图上画成虚线，没有场景演练。
- **训练失败后的恢复。** TRAINERROR 内交换 {TrainError entry req} 与 {resp}，随后两侧 PHY 的 RDI 经 {Req LinkError} 与 {Rsp LinkError} 进入 LinkError，适配层跟着进入 LinkError。重新训练的过程用观测间隔略去，之后由 {RDI Req Active} 恢复。
- **LinkReset / Disabled 之后。** 页面在重新使能后用观测间隔略去重新训练，再走 RDI 握手与 LinkInit。
- **唤醒请求。** 开源实现把 lp_wake_req 固定为 1；页面在 RDI Bringup 时才拉高它，以便看清唤醒握手。

### 波形与引脚

- 一格是压缩阶段里的代表性采样。一次带外 req / resp 交换占两格，一段主带图样占一格。时钟行只区分运行、门控与图样，不代表真实频率；时钟修复图样压缩成两格时钟接一格低电平。
- D2D 引脚视图按模块画出前送时钟 FW-CLK、数据 DATA、VALID 与 TRACK，命名取自教程协议篇第 51 页的模块图。带外每方向一根数据线、800 MT/s，主带为单端数据加差分前送时钟，见教程电气篇第 53、59 页。
- 数据包成帧、位级时序、图样的真实长度与重复次数、超时值、重试次数、多模块、Lane 修复与降宽降速的执行、Retimer、CXL 的 vLSM 与 ALMP、带外的寄存器访问与信用返回、Flit 的 CRC / 重传和加扰均未建模。

### 开源项目调研

没有找到现成的 UCIe 交互式状态机或波形演示。可作参考的开源项目如下，数据取自 2026-11-24 的 GitHub。

| 项目 | 许可 | 内容 | 对本页的用处 |
| --- | --- | --- | --- |
| [ucb-bar/ucie](https://github.com/ucb-bar/ucie) | BSD-3-Clause | UC Berkeley 的 UCIe 3.0 实现，Chisel 写的协议层、D2D 适配层与逻辑 PHY，外加 Verilog 的模拟 PHY 模型。持续更新 | 主要依据：AdapterSM、LinkTrainingSM、SBInit、MBInitSM、MBTrainSM、RDI 状态机与 RDI / FDI 接口定义 |
| [Stefanshi2019/ucie](https://github.com/Stefanshi2019/ucie) | BSD-3-Clause | 同一套数字实现的早期公开版本，对应 UCIe 1.1，2024 年后未更新 | 仅供对照，内容是上面的子集 |
| [ucb-ucie/ucieanalog](https://github.com/ucb-ucie/ucieanalog) | BSD-3-Clause | Berkeley 的模拟 PHY 仓库，2024 年后未更新 | 电气层面，本页未使用 |
| [tenstorrent/tt-oca-harness-aou](https://github.com/tenstorrent/tt-oca-harness-aou) | Apache-2.0 | AXI-over-UCIe 桥的 RTL，带一个 FDI 建立控制器。自述为预发布版本 | 可作 FDI 建立流程的第二个参照，本页未使用 |
| [zeroasiccorp/umi](https://github.com/zeroasiccorp/umi) | Apache-2.0 | Zero ASIC 的 UMI 协议。其博文描述了一个按 FDI / RDI 接口设计的 UCIe 1.1 RAW 模式原型，但没有给出该设计的仓库 | 说明 FDI / RDI 可以作为独立接口落地 |
| [Karim-64/ucie-phy-dv](https://github.com/Karim-64/ucie-phy-dv) | 未声明 | UCIe 3.0 PHY 的 SystemVerilog / UVM 验证环境 | 验证角度，本页未使用 |
| [wenxiaoyong/UCIe-Controller](https://github.com/wenxiaoyong/UCIe-Controller) | 未声明 | 自称 UCIe v2.0 控制器，实际只有架构文档，README 写明 RTL 尚未开始 | 没有可核对的实现，本页未使用 |

搜索结果里另有若干毕业设计与课程项目，规模小且没有许可声明，没有逐一核对。

### 来源与复现

源码阅读基于 ucb-bar/ucie 的提交 `a1d31cca00cb47246c09f71c6b7e15cf266e6cf7`，主要文件在 `scala/src/uciedigital/` 下：[AdapterSM.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/d2dadapter/AdapterSM.scala)、[RDIInterfaceBundle.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/interfaces/RDIInterfaceBundle.scala)、[FDIInterfaceBundle.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/interfaces/FDIInterfaceBundle.scala)、[Types.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/interfaces/Types.scala)、[LinkTrainingSM.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/logphy/modules/linktraining/LinkTrainingSM.scala)、[SBInit.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/logphy/modules/linktraining/SBInit.scala)、[MBInitSM.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/logphy/modules/linktraining/MBInitSM.scala)、[MBTrainSM.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/logphy/modules/linktraining/MBTrainSM.scala)、[RDIStateMachine.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/logphy/modules/rdi/RDIStateMachine.scala)、[RDIController.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/logphy/modules/rdi/RDIController.scala)、[ProtocolStateController.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/protocol/ProtocolStateController.scala)、[SidebandMessageEncodings.scala](https://github.com/ucb-bar/ucie/blob/a1d31cca00cb47246c09f71c6b7e15cf266e6cf7/scala/src/uciedigital/sideband/utils/SidebandMessageEncodings.scala)。

公开教程见 [UCIe Protocol](https://hc2023.hotchips.org/assets/program/tutorials/ucie/UCIe%20Protocol.pdf)（第 44–51 页）与 [Electrical, Form-Factor, and Compliance](https://hc2023.hotchips.org/assets/program/tutorials/ucie/Electrical%20Form%20Factor%20and%20Compliance.pdf)（第 52–60 页）。规范本身可在 [UCIe 联盟](https://www.uciexpress.org/specifications) 免费申请。

界面沿用 [PCIe 链路分析仪](https://techyan.github.io/protocol_playground/pcie/ltssm/) 的版式与配色，网页仅使用内置 JavaScript 和 SVG。运行 `node tests/ucie-link.mjs` 可复核场景路径、两侧握手、四相握手的顺序、Flit 的穿越条件与日志。打开页面后默认停在冷启动场景进入 LINKINIT 的那一步；地址栏的 `#场景/格点` 可以直接分享到某一格。RTL、目标 PHY 和硬件合规测试的状态均为 NOT_RUN。
