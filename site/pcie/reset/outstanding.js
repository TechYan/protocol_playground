// A and B have the same Requester ID, Tag, Length and Lower Address.
(() => {
  const lab = document.getElementById('outstanding');
  const slider = lab.querySelector('#tag-step');
  const common = [
    ['A 发出读请求', 'GPU → Host · MRd A', 'A 在途', 'PF0 为 A 分配 Tag 0x12。Host 尚未返回数据。'],
    ['PF0 完成 FLR', 'Host → PF0 · CfgWr，PF0 → Host · Cpl', '旧映射已释放', '图中已经过配置写的 Completion 和随后的 FLR。配置写的 Cpl 确认写入；读请求 A 的 CplD 仍可能在途。']
  ];
  const hold = [
    ['驱动暂缓重新使能 PF0', 'B 尚未发出', '无有效请求', '设备保持停止发起新请求。软件希望提交的 B 尚未占用 Tag 0x12。'],
    ['迟到的 CplD 被识别', 'Host → GPU · CplD A · 0xAAAA', '无有效请求', 'FLR 已完成，PF0 仍未重新使能。旧 CplD 按 Unexpected Completion 处理，数据不会交给 B。本例待旧事务处理完毕后才恢复请求。']
  ];
  const reuse = [
    ['B 提前占用原 Tag', 'GPU → Host · MRd B', 'B 在途，期待 0xBBBB', '驱动立即恢复请求。新请求复用了相同的 Requester ID 和 Tag，Host 仍可能返回 A 的数据。'],
    ['迟到的 CplD 错配到 B', 'Host → GPU · CplD A · 0xAAAA', 'B 错收 0xAAAA', '该示例中两笔请求的 Completion 匹配字段相同。CplD 不携带复位前后的代次标记，单靠内部 Tag 表无法分辨 A 和 B，导致 B 收到错误数据。']
  ];
  function render() {
    const policy = lab.querySelector('input[name="tag-policy"]:checked').value;
    const index = slider.valueAsNumber - 1;
    const steps = common.concat(policy === 'hold' ? hold : reuse);
    const [title, packet, entry, detail] = steps[index];
    lab.querySelector('#tag-counter').textContent = (index + 1) + ' / ' + steps.length;
    lab.querySelector('#tag-title').textContent = title;
    lab.querySelector('#tag-packet').textContent = packet;
    lab.querySelector('#tag-entry').textContent = entry;
    lab.querySelector('#tag-detail').textContent = detail;
    lab.classList.toggle('tag-collision', policy === 'reuse' && index === steps.length - 1);
  }
  function openLinkedLab() {
    if (location.hash === '#outstanding') lab.open = true;
  }
  openLinkedLab();
  window.addEventListener('hashchange', openLinkedLab);
  lab.addEventListener('input', render);
  render();
})();
