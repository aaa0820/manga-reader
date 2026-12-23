package io.github.aaa0820.apkinstaller

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PointF
import android.graphics.RectF
import android.graphics.Shader
import android.view.Choreographer
import android.view.View
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

/**
 * 原生仿真翻页覆盖层（几何思路借 Legado SimulationPageDelegate，代码自写）：
 * 整页位图由前端预渲染（页眉+正文+页脚，含背景图主题）空闲时送入缓存，
 * 动画期间本 View 盖在 WebView 之上接管绘制：
 * 触点 t 与页角 c 的垂直平分线为折线，依次画下层页+投影 / 当前页平面区 /
 * 背面（整页位图经折线反射矩阵镜像 + 纸色透印 + 渐变光影）。
 * 每帧只画三张整页位图与渐变，硬件加速，不分条重绘——这是与 WebView
 * canvas 版（28 条 drawImage、帧间隔 116ms+）的本质差别。
 * 手势由前端转发（触点 = 页角 + 手指位移），点按/松手收尾由本 View
 * 按 Choreographer 逐帧推进，结束回调前端切页。
 */
class PageCurlView(context: Context) : View(context) {

    // ---- 一次翻页的参数（rect 为设备像素，位图按 rect 拉伸绘制） ----
    var front: Bitmap? = null          // 被卷起的页（下一页方向=当前页，上一页方向=上一页）
    var under: Bitmap? = null          // 露出的下层页
    var dir = 1                        // 1=下一页（右角卷起） -1=上一页（左角卷起）
    var cornerTop = false
    var rectLeft = 0f
    var rectTop = 0f
    var rectW = 1f
    var rectH = 1f
    var bgColor = Color.WHITE
    var onFinished: ((Boolean) -> Unit)? = null  // true=翻过去 false=回弹取消

    private val touch = PointF()       // 触点（rect 局部坐标，设备像素）
    private var animating = false
    private var animToken = 0

    private val bmpPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE; strokeWidth = 1.5f
    }
    private val clipPath = Path()
    private val matrix = Matrix()
    private val dstRect = RectF()

    private fun corner(): PointF = PointF(
        if (dir > 0) rectW else 0f,
        if (cornerTop) 0f else rectH
    )

    /** 拖拽开始：触点停在页角附近（位移由前端 move 转发） */
    fun beginDrag() {
        stopAnim()
        val c = corner()
        touch.set(c.x, c.y)
        invalidate()
    }

    /** 前端转发手指位移（css px，相对按下点）；触点 = 页角 + 位移（Legado 同款） */
    fun dragTo(dxCss: Float, dyCss: Float, cssScale: Float) {
        if (animating) return
        val c = corner()
        touch.set(c.x + dxCss * cssScale, c.y + dyCss * cssScale)
        invalidate()
    }

    /** 点按翻页：触点从页角沿弧线走到对侧出口，时长由前端速度设置决定 */
    fun tapTurn(durationMs: Long) {
        val c = corner()
        val exit = exitPoint()
        val ctrl = PointF(c.x + (if (dir > 0) -0.62f else 0.62f) * rectW, c.y)
        animateTouch(durationMs, commit = true) { k ->
            val u = 1 - k
            PointF(
                u * u * c.x + 2 * u * k * ctrl.x + k * k * exit.x,
                u * u * c.y + 2 * u * k * ctrl.y + k * k * exit.y
            )
        }
    }

    /** 松手收尾：commit 触点直奔出口，cancel 回页角；时长前端按剩余距离/速度算好 */
    fun settle(commit: Boolean, durationMs: Long) {
        val from = PointF(touch.x, touch.y)
        val to = if (commit) exitPoint() else corner()
        animateTouch(durationMs, commit) { k ->
            PointF(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k)
        }
    }

    private fun exitPoint(): PointF = PointF(
        if (dir > 0) -0.38f * rectW else 1.38f * rectW,
        rectH * (if (cornerTop) 0.30f else 0.70f)
    )

    private fun animateTouch(durationMs: Long, commit: Boolean, posAt: (Float) -> PointF) {
        stopAnim()
        animating = true
        val token = ++animToken
        val dur = max(60L, durationMs)
        var startNs = 0L
        val frame = object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                if (token != animToken) return
                if (startNs == 0L) startNs = frameTimeNanos
                val raw = min(1f, (frameTimeNanos - startNs) / 1_000_000f / dur)
                // 收尾缓动：线性与 easeOutCubic 混合（纯 easeOut 前载太重像被抽走，
                // 纯线性尾段生硬）；回弹用 easeOutCubic 平稳落回页角
                val eased = if (commit) 0.5f * raw + 0.5f * (1 - (1 - raw).pow(3))
                            else 1 - (1 - raw).pow(3)
                val p = posAt(eased)
                touch.set(p.x, p.y)
                invalidate()
                if (raw < 1f) Choreographer.getInstance().postFrameCallback(this)
                else {
                    animating = false
                    onFinished?.invoke(commit)
                }
            }
        }
        Choreographer.getInstance().postFrameCallback(frame)
    }

    fun stopAnim() {
        animToken++
        animating = false
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val frontBmp = front ?: return
        val underBmp = under ?: return
        canvas.drawColor(bgColor)
        canvas.save()
        canvas.translate(rectLeft, rectTop)
        dstRect.set(0f, 0f, rectW, rectH)
        val c = corner()
        val dx = c.x - touch.x
        val dy = c.y - touch.y
        val dist = hypot(dx, dy)
        if (dist < 2f) {
            // 未起卷：下一页方向露当前页，上一页方向露当前页（下层）
            canvas.drawBitmap(if (dir > 0) frontBmp else underBmp, null, dstRect, bmpPaint)
            canvas.restore()
            return
        }
        // 折线 = 触点与页角的垂直平分线；n 为法线（指向页角侧）
        val mx = (touch.x + c.x) / 2f
        val my = (touch.y + c.y) / 2f
        val nx = dx / dist
        val ny = dy / dist
        val progress = min(1f, dist / (1.35f * rectW))
        val shadeK = sin(Math.PI * progress).toFloat().pow(0.7f)

        val flatPoly = clipHalfPlane(mx, my, nx, ny, keepCornerSide = false)
        val flapPoly = clipHalfPlane(mx, my, nx, ny, keepCornerSide = true)
        if (flatPoly.isEmpty()) {
            canvas.drawBitmap(underBmp, null, dstRect, bmpPaint)
            canvas.restore()
            return
        }

        // 1) 下层页整页
        canvas.drawBitmap(underBmp, null, dstRect, bmpPaint)

        // 2) 卷起的页在下层上的投影：折线页角侧渐变暗带，裁到卷起区
        if (flapPoly.isNotEmpty() && shadeK > 0.01f) {
            val band = rectW * 0.16f
            canvas.save()
            clipPath.reset(); polyPath(flapPoly, clipPath); canvas.clipPath(clipPath)
            fillPaint.shader = LinearGradient(
                mx, my, mx + nx * band, my + ny * band,
                intArrayOf(
                    Color.argb((0.38f * shadeK * 255).toInt(), 0, 0, 0),
                    Color.argb((0.16f * shadeK * 255).toInt(), 0, 0, 0),
                    Color.TRANSPARENT
                ),
                floatArrayOf(0f, 0.4f, 1f), Shader.TileMode.CLAMP
            )
            canvas.drawRect(0f, 0f, rectW, rectH, fillPaint)
            fillPaint.shader = null
            canvas.restore()
        }

        // 3) 当前页平面区 + 靠折线阴影
        canvas.save()
        clipPath.reset(); polyPath(flatPoly, clipPath); canvas.clipPath(clipPath)
        canvas.drawBitmap(frontBmp, null, dstRect, bmpPaint)
        if (shadeK > 0.01f) {
            val band = rectW * 0.09f
            fillPaint.shader = LinearGradient(
                mx - nx * band, my - ny * band, mx, my,
                Color.TRANSPARENT,
                Color.argb((0.20f * shadeK * 255).toInt(), 0, 0, 0),
                Shader.TileMode.CLAMP
            )
            canvas.drawRect(0f, 0f, rectW, rectH, fillPaint)
            fillPaint.shader = null
        }
        canvas.restore()

        // 4) 背面：卷起区经折线反射，整页位图镜像 + 纸色透印 + 光影渐变
        if (flapPoly.isNotEmpty()) {
            val reflected = flapPoly.map { reflect(it, mx, my, nx, ny) }
            canvas.save()
            clipPath.reset(); polyPath(reflected, clipPath); canvas.clipPath(clipPath)
            // 反射矩阵：p' = p - 2((p-m)·n)n
            val a = 1 - 2 * nx * nx
            val b = -2 * nx * ny
            val d = 1 - 2 * ny * ny
            val mn = mx * nx + my * ny
            matrix.setValues(floatArrayOf(
                a, b, 2 * mn * nx,
                b, d, 2 * mn * ny,
                0f, 0f, 1f
            ))
            canvas.concat(matrix)
            canvas.drawBitmap(frontBmp, null, dstRect, bmpPaint)
            canvas.restore()

            canvas.save()
            clipPath.reset(); polyPath(reflected, clipPath); canvas.clipPath(clipPath)
            // 纸色透印：背面文字隔纸透出，压一层页底色
            fillPaint.color = bgColor
            fillPaint.alpha = 56
            canvas.drawRect(-rectW, -rectH, rectW * 2, rectH * 2, fillPaint)
            fillPaint.alpha = 255
            // 光影：靠折线亮边 → 中段微暗 → 触点外脊深灰（照 Legado 录屏）
            val bk = 0.35f + 0.65f * shadeK
            fillPaint.shader = LinearGradient(
                mx, my, touch.x, touch.y,
                intArrayOf(
                    Color.argb((0.30f * bk * 255).toInt(), 255, 255, 255),
                    Color.argb((0.04f * bk * 255).toInt(), 255, 255, 255),
                    Color.argb((0.10f * bk * 255).toInt(), 0, 0, 0),
                    Color.argb((0.40f * bk * 255).toInt(), 0, 0, 0),
                    Color.argb((0.14f * bk * 255).toInt(), 0, 0, 0)
                ),
                floatArrayOf(0f, 0.25f, 0.55f, 0.85f, 1f), Shader.TileMode.CLAMP
            )
            canvas.drawRect(-rectW, -rectH, rectW * 2, rectH * 2, fillPaint)
            fillPaint.shader = null
            canvas.restore()

            // 折线描边
            val seg = foldSegment(mx, my, nx, ny)
            if (seg != null) {
                linePaint.color = Color.argb(64, 0, 0, 0)
                canvas.drawLine(seg[0].x, seg[0].y, seg[1].x, seg[1].y, linePaint)
            }
        }
        canvas.restore()
    }

    private fun reflect(p: PointF, mx: Float, my: Float, nx: Float, ny: Float): PointF {
        val s = (p.x - mx) * nx + (p.y - my) * ny
        return PointF(p.x - 2 * s * nx, p.y - 2 * s * ny)
    }

    /** 页面矩形按折线半平面裁剪（Sutherland–Hodgman） */
    private fun clipHalfPlane(
        mx: Float, my: Float, nx: Float, ny: Float, keepCornerSide: Boolean
    ): List<PointF> {
        var poly = listOf(
            PointF(0f, 0f), PointF(rectW, 0f), PointF(rectW, rectH), PointF(0f, rectH)
        )
        val sign = if (keepCornerSide) 1f else -1f
        val out = mutableListOf<PointF>()
        for (i in poly.indices) {
            val cur = poly[i]
            val prev = poly[(i + poly.size - 1) % poly.size]
            val curD = sign * ((cur.x - mx) * nx + (cur.y - my) * ny)
            val prevD = sign * ((prev.x - mx) * nx + (prev.y - my) * ny)
            val curIn = curD >= -0.01f
            val prevIn = prevD >= -0.01f
            if (curIn != prevIn) {
                val t = prevD / (prevD - curD)
                out.add(PointF(prev.x + (cur.x - prev.x) * t, prev.y + (cur.y - prev.y) * t))
            }
            if (curIn) out.add(cur)
        }
        poly = out
        return poly
    }

    private fun polyPath(poly: List<PointF>, path: Path) {
        if (poly.isEmpty()) return
        path.moveTo(poly[0].x, poly[0].y)
        for (i in 1 until poly.size) path.lineTo(poly[i].x, poly[i].y)
        path.close()
    }

    /** 折线与页面矩形的交线段（描边用） */
    private fun foldSegment(mx: Float, my: Float, nx: Float, ny: Float): Array<PointF>? {
        // 折线方向 d = (-ny, nx)，参数方程 m + s*d 与四边求交
        val ddx = -ny
        val ddy = nx
        val pts = mutableListOf<PointF>()
        if (abs(ddx) > 1e-4f) {
            for (xEdge in floatArrayOf(0f, rectW)) {
                val s = (xEdge - mx) / ddx
                val y = my + s * ddy
                if (y in -1f..rectH + 1f) pts.add(PointF(xEdge, y.coerceIn(0f, rectH)))
            }
        }
        if (abs(ddy) > 1e-4f) {
            for (yEdge in floatArrayOf(0f, rectH)) {
                val s = (yEdge - my) / ddy
                val x = mx + s * ddx
                if (x in -1f..rectW + 1f) pts.add(PointF(x.coerceIn(0f, rectW), yEdge))
            }
        }
        if (pts.size < 2) return null
        // 取相距最远两点
        var best = arrayOf(pts[0], pts[1])
        var bestD = -1f
        for (i in pts.indices) for (j in i + 1 until pts.size) {
            val dd = hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)
            if (dd > bestD) { bestD = dd; best = arrayOf(pts[i], pts[j]) }
        }
        return best
    }
}
