/**
 * 层级返回栈：抽屉/弹窗/设置面板打开时先注册一个处理器，
 * 安卓返回键/手势、桌面 Esc 触发返回时优先关最上层浮层，
 * 没有浮层时才走 App 的页面层级（阅读器→详情→来处→首页→退出）。
 */
type BackHandler = () => boolean;

const stack: BackHandler[] = [];

/** 注册浮层返回处理器，返回注销函数（浮层关闭/组件卸载时调用）。 */
export function registerBackHandler(handler: BackHandler): () => void {
  stack.push(handler);
  return () => {
    const i = stack.indexOf(handler);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** 尝试让最上层浮层消费这次返回；消费了返回 true。 */
export function consumeBackByOverlay(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i]()) return true;
  }
  return false;
}
