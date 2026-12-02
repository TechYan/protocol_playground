/* Five checkpoints per scenario. Signals observe the GPU branch in a non-FLIT example. */
(() => {
  "use strict";

  const states = {
    run: "正常", control: "发起控制", reset: "复位", train: "训练",
    off: "不可用", quiesce: "停止新请求", init: "初始化", absent: "未使能",
    local: "按归属清理", hold: "等待启用"
  };
  const running = {
    host: "run", uplink: "run", sw: "run", nic: "run", link: "run",
    dll: "run", pf0: "run", pf1: "run", vf0: "run", vf1: "run", app: "run"
  };
  const normalSignals = {power: "ON", perst: "1", ltssm: "L0", dl: "DL_Up", wire: "MRd / CplD / MWr"};
  function step(label, title, detail, nodes = {}, signals = {}, traffic = "all") {
    return {label, title, detail, nodes: {...running, ...nodes}, signals: {...normalSignals, ...signals}, traffic};
  }
  const initial = step("运行", "两条分支均有业务", "同一交换机下挂 GPU 和网卡。GPU 的 PF0 已使能 VF0、VF1，PF1 独立运行。可同时追踪一笔 VF0 的读请求和网卡流量。");
  const gpuReset = {link: "reset", dll: "reset", pf0: "reset", pf1: "reset", vf0: "absent", vf1: "absent", app: "local"};
  const gpuTraining = {link: "train", dll: "init", pf0: "hold", pf1: "hold", vf0: "absent", vf1: "absent", app: "hold"};
  const trainingSignals = {ltssm: "Detect → L0", dl: "Down → Up", wire: "TS1/TS2 → InitFC"};
  const restoreGpu = "链路和配置访问就绪后，软件恢复 PF 的 BAR、Command 和中断配置，再使能 SR-IOV、配置 VF 与队列。这里展示驱动选择恢复原业务的结果。";

  function hotReset(rootPort) {
    const port = rootPort ? "Root Port" : "GPU 所在的交换机下游端口";
    const triggerNodes = rootPort ? {host: "control", uplink: "train", sw: "control", link: "train"} : {sw: "control", link: "train"};
    const branchReset = rootPort ? {uplink: "reset", sw: "reset", nic: "reset"} : {};
    const branchRecovery = rootPort ? {uplink: "train", sw: "init", nic: "init"} : {};
    return {
      label: "Hot Reset / SBR", family: "Conventional Reset",
      trigger: port + "的 Type 1 Bridge Control[6]（SBR）置 1。",
      scope: rootPort ? "Root Port 以下整个子树，包括交换机、网卡和 GPU 的全部 Function。" : "GPU 下游分支，包括两个 PF 和 PF0 创建的 VF。网卡分支和交换机上行链路继续工作。",
      watch: rootPort ? "检查发起端口配置保持，交换机两条下行链路均进入复位。恢复时先确认桥路由可用，再访问 GPU 和网卡。" : "观察 GPU 下行链路的 Hot Reset 指示与 DL_Down，同时跟踪网卡事务能否完成。发起端口自己的桥配置保持有效。",
      notes: "按经典 Non-Flit 链路绘制。Hot Reset 通过训练有序集传播，PERST# 保持释放。Sticky 字段按属性保留，HBM 和 PHY 模拟域的复位范围取决于芯片接线。",
      steps: [
        initial,
        step("触发", "在" + port + "设置 SBR", rootPort
          ? "Root Port 先向交换机发出带 Hot Reset 指示的 TS1。本帧取交换机已开始向 GPU 转发该指示的时刻，GPU 链路也开始进入 Recovery。交换机同样会向已连接的网卡分支传播。"
          : "桥的下游链路发送带 Hot Reset 指示的 TS1。只写了这个下游端口的 Bridge Control，另一条分支仍可收发 TLP。",
          triggerNodes, {ltssm: "Recovery", wire: "TS1 · Hot Reset"}, "training"),
        step("复位", rootPort ? "复位传播至两条下游分支" : "GPU 分支进入 Hot Reset", rootPort
          ? "交换机与两个 Endpoint 的 PCIe 状态进入复位范围。GPU 的 PF0、PF1 初始化，PF0 的 VF Enable 清除。Root Port 保留自己的配置。"
          : "GPU 的上游端口报告 DL_Down。数据链路状态初始化，PF0、PF1 的相应配置回到复位值。VF Enable 清除，两个 VF 从配置拓扑消失。",
          {...gpuReset, ...branchReset}, {ltssm: "Hot Reset", dl: "DL_Down", wire: "Hot Reset 有序集"}, "training"),
        step("重训", "清除 SBR，重新建立链路", rootPort
          ? "交换机上行和下行链路各自训练，随后初始化数据链路与流控。各条链路的就绪时刻可以不同。"
          : "GPU 分支重新训练。物理层返回 L0 后，数据链路完成流控初始化，PF 才能继续配置；此时 PF0 的 VF 尚待软件使能。",
          {...gpuTraining, ...branchRecovery}, trainingSignals, "training"),
        step("恢复", "恢复配置并重新建立队列", rootPort ? "软件恢复桥的总线号和地址窗口，再恢复两个 Endpoint。GPU 重新使能 VF，网卡重新建立队列。" : restoreGpu)
      ]
    };
  }

  function fundamental(cold) {
    const kind = cold ? "Cold" : "Warm";
    return {
      label: kind + " Reset", family: "Fundamental Reset",
      trigger: cold ? "GPU 插槽主电源关闭后重新上电，平台按板级时序释放 PERST#。" : "GPU 插槽主电源保持接通，平台对该卡断言并释放 PERST#。",
      scope: "示例给 GPU 独立插槽电源和 PERST#。GPU 端口和全部 Function 在该域内，交换机与网卡独立供电。",
      watch: cold ? "比较 GPU 主电源、PERST#、PHY Ready 和首个成功的配置访问。检查辅助供电域的寄存器属性。" : "主电源持续有效。观察 PERST# 的有效区间、PHY Ready、LTSSM 和 DLL 何时允许访问。",
      notes: "Cold 与 Warm 按主电源是否经历断电区分。图中 PERST# 是这块插卡的带外复位实现。共享复位线或电源轨可能扩大范围，GPU 核、HBM 和 PLL 的行为取决于芯片设计。",
      steps: [
        initial,
        cold
          ? step("断电", "断开 GPU 主电源", "平台关闭此插槽主电源。GPU 链路停止传输，Endpoint 不再可访问。图中 PERST# 为板侧拉低值。", {link: "off", dll: "off", pf0: "off", pf1: "off", vf0: "off", vf1: "off", app: "off"}, {power: "OFF", perst: "0", ltssm: "无时钟", dl: "不可观测", wire: "无 GPU 流量"}, "none")
          : step("断言", "有电时断言 PERST#", "GPU 输入 PERST# 变低。PCIe 端口进入 Fundamental Reset，链路停止传输，网卡仍可工作。", gpuReset, {perst: "0", ltssm: "复位中", dl: "DL_Down", wire: "带外 PERST#"}, "none"),
        step("保持", cold ? "上电并保持 PERST# 有效" : "保持 GPU 复位", cold
          ? "主电源恢复，平台仍保持 PERST# 为低，等待电源和参考时钟满足板级要求。软件尚无法访问 GPU 配置空间。"
          : "普通配置状态按 Fundamental Reset 属性初始化。即使主电源一直存在，也需要重新训练链路并恢复设备配置。",
          gpuReset, {perst: "0", ltssm: "复位中", dl: "DL_Down", wire: "无 GPU 流量"}, "none"),
        step("重训", "释放 PERST# 并建立链路", "PERST# 回到高电平。具备时钟和 PHY 就绪条件后启动训练；进入 L0，再完成数据链路及流控初始化。", gpuTraining, trainingSignals, "training"),
        step("恢复", "驱动配置 PF，再恢复 VF", restoreGpu)
      ]
    };
  }

  function functionReset(physical) {
    const target = physical ? "PF0" : "VF0";
    const draining = physical ? {pf0: "quiesce", vf0: "quiesce", vf1: "quiesce"} : {vf0: "quiesce"};
    const affected = physical ? {pf0: "reset", vf0: "absent", vf1: "absent"} : {vf0: "reset"};
    const restoring = physical ? {pf0: "init", vf0: "absent", vf1: "absent"} : {vf0: "init"};
    return {
      label: physical ? "PF FLR" : "VF FLR", family: "Function Level Reset",
      trigger: "对 " + target + " 的 PCIe Device Control[15] 写 1。Device Capabilities[28] 宣告 FLR 支持，SR-IOV 规定 VF 必须支持 FLR。",
      scope: physical ? "PF0 及其创建的 VF0、VF1；独立 PF1、共享 DLL 和网卡继续工作。" : "PF0 的 VF0。PF0、VF1、PF1 和共享链路继续工作，VF0 的配置标识仍然存在。",
      watch: physical
        ? "分别监视 PF0 的 VF Enable 与 PF1 的 DMA Completion。清理共享队列时保留 PF1 的条目。"
        : "按 Requester ID 跟踪 VF0 未完成的读事务。另一个 VF 的 Completion、队列和中断应能正常完成。",
      notes: "FLR 操作的 100 ms 要求与驱动恢复业务、旧事务隔离是不同的时间点。主动复位前先停新请求并处理在途事务，Transactions Pending 只反映相关的未完成 Non-Posted 请求。",
      steps: [
        initial,
        step("触发", "静默目标后写 Initiate FLR", physical
          ? "先协调 PF0 和它创建的 VF 停止新任务。软件核对在途事务后写 PF0 的 Device Control。目标返回这次配置写的 Completion，随后执行 FLR。"
          : "驱动停止 VF0 提交新请求，处理在途事务，再对 VF0 的配置空间发起 CfgWr。VF0 返回此写的 Completion，随后执行 FLR。",
          {host: "control", ...draining}, {wire: "CfgWr " + target + " → Cpl"}, "control"),
        step("复位", physical ? "PF0 复位，两个 VF 消失" : "VF0 局部复位", physical
          ? "PF0 的 SR-IOV VF Enable 清零，VF0 和 VF1 的配置标识随之消失。共享链路持续为 PF1 转发事务。"
          : "仅 VF0 的资源进入复位。PF0 的 VF Enable 保持置位，VF0 仍存在；共享 DMA 引擎可以继续为 VF1 服务。",
          {...affected, app: "local"}, {wire: physical ? "PF1 · MRd / CplD" : "VF1 · MRd / CplD"}, "others"),
        step("配置", "恢复 " + target + " 的配置与上下文", physical
          ? "PF0 完成 FLR，软件重新配置允许访问的 BAR、Command 与中断。此时两个 VF 仍未使能。"
          : "VF0 完成 FLR 后，驱动重建它的队列与中断。VF 的 BAR 地址分配由 PF 的 SR-IOV 能力管理。",
          {...restoring, app: "local"}, {wire: "CfgWr / Cpl"}, "control"),
        step("恢复", physical ? "软件重新创建 VF 并启用业务" : "VF0 重新加入业务", physical
          ? "软件再次设置 PF0 的 SR-IOV 参数、使能 VF，并重新配置两个 VF 的驱动上下文。此前的 VF 队列和在途任务不会自动恢复。"
          : "VF0 在新的队列上下文中发起请求。检查此前发出的请求不会与新使用的 Tag 错配，其他 Function 的业务持续有效。")
      ]
    };
  }

  const disable = {
    label: "Link Disable", family: "链路控制",
    trigger: "在 GPU 所在的交换机下游端口设置 Link Control[4]，再清零以重新启用。",
    scope: "GPU 链路被禁用。GPU 上游端口观察到 DL_Down 后，按协议初始化设备侧相关状态。",
    watch: "同时观察 Disabled、DL_Down 和 VF Enable。仅有 Link Disable 控制位的回读值，还不能确认链路已经到达 Disabled。",
    notes: "示例从已工作的 Non-Flit L0 链路开始，并假定未触发 DPC。区分训练序列中的 Disable Link 与 Hot Reset 指示，也要区分交换机下游端口和 GPU 上游端口各自的 DL_Down 行为。",
    steps: [
      initial,
      step("禁用", "请求禁用 GPU 下行链路", "软件设置 Link Disable。下游端口在训练序列中给出 Disable Link 指示，GPU 与其退出正常数据传输。", {sw: "control", link: "train"}, {ltssm: "L0 → Disabled", wire: "TS1 · Disable Link"}, "training"),
      step("断链", "GPU 上游端口报告 DL_Down", "GPU 链路留在 Disabled。GPU 依据上游端口的 DL_Down 规则复位相关配置和协议状态。另一个下游端口仍与网卡通信。", {...gpuReset, link: "off"}, {ltssm: "Disabled", dl: "DL_Down", wire: "Electrical Idle"}, "none"),
      step("重训", "重新启用链路并恢复数据链路", "软件清除 Link Disable，下行链路重新检测并训练，随后重建数据链路。GPU 的 PF 需要恢复配置。", gpuTraining, trainingSignals, "training"),
      step("恢复", "重建 GPU Function 的配置", restoreGpu)
    ]
  };

  const powerManagement = {
    label: "PM Reset", family: "电源管理",
    trigger: "PF1 的 PMCSR.PowerState 从 D3hot 写回 D0，且 PMCSR.No_Soft_Reset = 0。",
    scope: "此例选择无 VF 的 PF1，并假定它和其余 Function 的业务资源隔离，其他 Function 保持 D0，链路保持 L0。",
    watch: "跟踪 PF1 的 PMCSR 和重建 DMA 队列的时刻，观察 PF0 仍在 D0 时是否继续返回 Completion。",
    notes: "No_Soft_Reset = 1 时，这次软件 D 状态转换保留功能上下文。多 Function 设备的共享电源域和副作用应按具体器件核实。",
    steps: [
      initial,
      step("休眠", "将 PF1 切入 D3hot", "软件让 PF1 停止工作，再写其 PMCSR 的 PowerState。PF1 暂停正常 I/O，配置访问仍用于后续的电源状态转换。", {host: "control", pf1: "off"}, {wire: "PMCSR ← D3hot"}, "control"),
      step("复位", "PF1 回到 D0，触发内部初始化", "软件写 PF1 的 PMCSR 返回 D0。由于本例 No_Soft_Reset 为 0，PF1 需要重新初始化。PF0 在该窗口继续使用同一链路。", {pf1: "reset", app: "local"}, {wire: "PMCSR ← D0"}, "control"),
      step("配置", "恢复 PF1 的业务上下文", "驱动等待规定的恢复时间和设备就绪，再配置 PF1 的队列和中断。", {pf1: "init", app: "local"}, {wire: "CfgWr / Cpl"}, "control"),
      step("恢复", "PF1 恢复正常 I/O", "PF1 在 D0 中使用重新配置的资源工作。检查 PF0 的 VF 配置和队列在此示例中始终有效。")
    ]
  };

  const retrain = {
    label: "Link Retrain", family: "链路控制",
    trigger: "软件在 GPU 所在的下游端口将 Link Control[5]（Retrain Link）写 1。",
    scope: "训练期间 GPU 链路暂停普通 TLP 传输。本例成功返回 L0，并始终未出现 DL_Down。",
    watch: "比较 LTSSM 与数据链路状态，记录训练结束时的协商速率、位宽。确认 VF Enable 以及队列内尚未完成的事务得以保留。",
    notes: "训练失败并导致 DL_Down 时，改用上游端口 DL_Down 的规则评估。L0 → Recovery 本身不足以判定 Function 已复位。",
    steps: [
      initial,
      step("触发", "下游端口写 Retrain Link", "软件发起重训，链路从 L0 前往 Recovery。此时保留 GPU 两个 PF 的配置与 VF 实例。", {sw: "control", link: "train"}, {ltssm: "L0 → Recovery", wire: "训练序列"}, "training"),
      step("训练", "在 Recovery 交换训练序列", "GPU 链路暂停普通 TLP。本例物理层未报告 Link Down，数据链路上下文保持，网卡分支继续传输。", {link: "train"}, {ltssm: "Recovery", wire: "TS1 / TS2"}, "training"),
      step("回到 L0", "检查新的链路参数", "训练成功，两端重新进入 L0。读取 Link Status 检查协商结果，先前暂停的业务可以继续。", {}, {wire: "TLP 恢复"}, "all"),
      step("继续", "继续先前的事务", "PF 和 VF 使用原有队列。检查完成的数据能匹配之前发出的读请求，流控和 Replay 上下文没有经历重新初始化。")
    ]
  };

  const scenarios = {
    hot: hotReset(false), vf: functionReset(false), pf: functionReset(true),
    cold: fundamental(true), warm: fundamental(false), disable, pm: powerManagement, retrain
  };
  const rootHotReset = hotReset(true);
  function getScenario(id, scope = "downstream") {
    if (id === "hot" && scope === "root") return rootHotReset;
    return Object.prototype.hasOwnProperty.call(scenarios, id) ? scenarios[id] : undefined;
  }

  const sources = [
    {label: "PCI-SIG · PCI Express Base Specification（§2.9、§6.6、§9.2）", url: "https://pcisig.com/specification-overview/pci-express-base"},
    {label: "PCI-SIG · SBR 的端口边界与 DL_Down", url: "https://pcisig.com/faq?field_category_value%5B%5D=pci_express_2.0"},
    {label: "AMD PG213 · Reset 与按 Function 完成握手", url: "https://docs.amd.com/r/en-US/pcie4_uscale_plus/Resets"},
    {label: "Linux PCI 核心 · FLR、PM Reset 与 SBR 的软件实现", url: "https://github.com/torvalds/linux/blob/master/drivers/pci/pci.c"}
  ];
  window.PcieResetScenarios = {
    order: ["hot", "vf", "pf", "cold", "warm", "disable", "pm", "retrain"],
    states, scenarios, sources, getScenario
  };
})();
