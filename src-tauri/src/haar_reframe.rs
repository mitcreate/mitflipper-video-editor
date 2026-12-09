use std::path::Path;

#[derive(Debug, Clone)]
pub struct HaarRect {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
    pub weight: f64,
}

#[derive(Debug, Clone)]
pub struct HaarWeakNode {
    pub left: i32,
    pub right: i32,
    pub feature_idx: usize,
    pub threshold: f64,
}

#[derive(Debug, Clone)]
pub struct HaarTree {
    pub nodes: Vec<HaarWeakNode>,
    pub leaf_values: Vec<f64>,
}

#[derive(Debug, Clone)]
pub struct HaarStage {
    pub threshold: f64,
    pub trees: Vec<HaarTree>,
}

#[derive(Debug, Clone)]
pub struct HaarCascade {
    pub win_w: usize,
    pub win_h: usize,
    pub stages: Vec<HaarStage>,
    pub features: Vec<Vec<HaarRect>>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReframePoint {
    pub time_sec: f64,
    pub x: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub confidence: f64,
    pub had_face: bool,
}

fn extract_tag_inner<'a>(s: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = s.find(&open)? + open.len();
    let end = s[start..].find(&close)? + start;
    Some(&s[start..end])
}

fn extract_blocks<'a>(mut s: &'a str, tag: &str) -> Vec<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    while let Some(pos) = s.find(&open) {
        let content_start = pos + open.len();
        let after = &s[content_start..];
        let Some(rel_end) = after.find(&close) else {
            // Handle nested tags manually by depth scan
            let mut depth = 1usize;
            let mut cursor = content_start;
            while depth > 0 && cursor < s.len() {
                let next_open = s[cursor..].find(&open).map(|i| cursor + i);
                let next_close = s[cursor..].find(&close).map(|i| cursor + i);
                match (next_open, next_close) {
                    (Some(o), Some(c)) if o < c => {
                        depth += 1;
                        cursor = o + open.len();
                    }
                    (_, Some(c)) => {
                        depth -= 1;
                        if depth == 0 {
                            out.push(&s[content_start..c]);
                            s = &s[c + close.len()..];
                            break;
                        }
                        cursor = c + close.len();
                    }
                    _ => break,
                }
            }
            if depth > 0 {
                break;
            }
            continue;
        };

        // Check if another open tag exists before this close tag
        let candidate_end = content_start + rel_end;
        if s[content_start..candidate_end].contains(&open) {
            let mut depth = 1usize;
            let mut cursor = content_start;
            let mut matched_end = None;
            while depth > 0 && cursor < s.len() {
                let next_open = s[cursor..].find(&open).map(|i| cursor + i);
                let next_close = s[cursor..].find(&close).map(|i| cursor + i);
                match (next_open, next_close) {
                    (Some(o), Some(c)) if o < c => {
                        depth += 1;
                        cursor = o + open.len();
                    }
                    (_, Some(c)) => {
                        depth -= 1;
                        if depth == 0 {
                            matched_end = Some(c);
                            break;
                        }
                        cursor = c + close.len();
                    }
                    _ => break,
                }
            }
            if let Some(end_abs) = matched_end {
                out.push(&s[content_start..end_abs]);
                s = &s[end_abs + close.len()..];
            } else {
                break;
            }
        } else {
            out.push(&s[content_start..candidate_end]);
            s = &s[candidate_end + close.len()..];
        }
    }
    out
}

fn parse_f64_tokens(s: &str) -> Vec<f64> {
    s.split_whitespace()
        .filter_map(|t| t.parse::<f64>().ok())
        .collect()
}

impl HaarCascade {
    pub fn from_xml_file(path: &Path) -> Result<Self, String> {
        let raw = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed reading Haar XML {}: {e}", path.display()))?;
        Self::from_xml_str(&raw)
    }

    pub fn from_xml_str(xml: &str) -> Result<Self, String> {
        let win_h = extract_tag_inner(xml, "height")
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(20);
        let win_w = extract_tag_inner(xml, "width")
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(20);

        let stages_xml = extract_tag_inner(xml, "stages")
            .ok_or_else(|| "Missing <stages> in Haar XML".to_string())?;
        let mut stages = Vec::new();
        for stage_blk in extract_blocks(stages_xml, "_") {
            let threshold = extract_tag_inner(stage_blk, "stageThreshold")
                .and_then(|t| t.trim().parse::<f64>().ok())
                .unwrap_or(0.0);
            let wc_xml = extract_tag_inner(stage_blk, "weakClassifiers").unwrap_or("");
            let mut trees = Vec::new();
            for tree_blk in extract_blocks(wc_xml, "_") {
                let inodes_raw = extract_tag_inner(tree_blk, "internalNodes").unwrap_or("");
                let nums = parse_f64_tokens(inodes_raw);
                let mut nodes = Vec::new();
                for chunk in nums.chunks_exact(4) {
                    nodes.push(HaarWeakNode {
                        left: chunk[0] as i32,
                        right: chunk[1] as i32,
                        feature_idx: chunk[2] as usize,
                        threshold: chunk[3],
                    });
                }
                let leaf_raw = extract_tag_inner(tree_blk, "leafValues").unwrap_or("");
                let leaf_values = parse_f64_tokens(leaf_raw);
                if !nodes.is_empty() && !leaf_values.is_empty() {
                    trees.push(HaarTree { nodes, leaf_values });
                }
            }
            if !trees.is_empty() {
                stages.push(HaarStage { threshold, trees });
            }
        }

        let feats_xml = extract_tag_inner(xml, "features")
            .ok_or_else(|| "Missing <features> in Haar XML".to_string())?;
        let mut features = Vec::new();
        for f_blk in extract_blocks(feats_xml, "_") {
            let rects_xml = extract_tag_inner(f_blk, "rects").unwrap_or("");
            let mut rects = Vec::new();
            for r_blk in extract_blocks(rects_xml, "_") {
                let vals = parse_f64_tokens(r_blk);
                if vals.len() >= 5 {
                    rects.push(HaarRect {
                        x: vals[0] as usize,
                        y: vals[1] as usize,
                        w: vals[2] as usize,
                        h: vals[3] as usize,
                        weight: vals[4],
                    });
                }
            }
            features.push(rects);
        }

        if stages.is_empty() || features.is_empty() {
            return Err("Haar cascade XML parsed 0 stages or features".into());
        }

        Ok(Self {
            win_w,
            win_h,
            stages,
            features,
        })
    }

    pub fn detect_best_face_center_x(&self, gray: &[u8], w: usize, h: usize) -> Option<(f64, f64)> {
        if w < self.win_w + 4 || h < self.win_h + 4 || gray.len() < w * h {
            return None;
        }

        let mut pyr_w = w;
        let mut pyr_h = h;
        let mut pyr_img = gray.to_vec();
        let mut detections: Vec<(f64, f64, f64)> = Vec::new(); // (norm_cx, area_weight, score)

        while pyr_w >= self.win_w + 4 && pyr_h >= self.win_h + 4 {
            let (ii, sq_ii, stride) = build_integral_images(&pyr_img, pyr_w, pyr_h);
            let norm_w = self.win_w.saturating_sub(2).max(1);
            let norm_h = self.win_h.saturating_sub(2).max(1);
            let inv_area = 1.0 / ((norm_w * norm_h) as f64);

            let max_x = pyr_w - self.win_w;
            let max_y = pyr_h - self.win_h;
            let step = if pyr_w > 180 { 2 } else { 1 };

            let mut y = 0usize;
            while y <= max_y {
                let mut x = 0usize;
                while x <= max_x {
                    let nsum = rect_sum(&ii, stride, x + 1, y + 1, norm_w, norm_h);
                    let nsq = rect_sum(&sq_ii, stride, x + 1, y + 1, norm_w, norm_h);
                    let mean = nsum * inv_area;
                    let var = (nsq * inv_area) - (mean * mean);
                    if var > 20.0 {
                        let norm_factor = var.sqrt();
                        if let Some(margin) = self.eval_window(&ii, stride, x, y, inv_area, norm_factor) {
                            let cx = (x as f64 + (self.win_w as f64) * 0.5) / (pyr_w as f64);
                            let rel_size = (self.win_w as f64) / (pyr_w as f64);
                            detections.push((cx, rel_size, margin));
                        }
                    }
                    x += step;
                }
                y += step;
            }

            let next_w = ((pyr_w as f64) / 1.22).round() as usize;
            let next_h = ((pyr_h as f64) / 1.22).round() as usize;
            if next_w == pyr_w || next_h == pyr_h || next_w < self.win_w + 4 || next_h < self.win_h + 4 {
                break;
            }
            pyr_img = downsample_gray_bilinear(&pyr_img, pyr_w, pyr_h, next_w, next_h);
            pyr_w = next_w;
            pyr_h = next_h;
        }

        if detections.is_empty() {
            return None;
        }

        // Cluster around strongest detection using 1D weighted average within +/-0.12
        detections.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
        let anchor_cx = detections[0].0;
        let mut sum_w = 0.0;
        let mut sum_x = 0.0;
        let mut count = 0usize;
        for &(cx, sz, margin) in &detections {
            if (cx - anchor_cx).abs() <= 0.14 {
                let w = (margin.max(0.05)) * (sz + 0.05);
                sum_w += w;
                sum_x += cx * w;
                count += 1;
            }
        }
        if sum_w <= 0.0 {
            return Some((anchor_cx, 0.5));
        }
        let conf = ((count as f64) / 4.0).clamp(0.35, 1.0);
        Some(((sum_x / sum_w).clamp(0.05, 0.95), conf))
    }

    fn eval_window(
        &self,
        ii: &[u64],
        stride: usize,
        ox: usize,
        oy: usize,
        inv_area: f64,
        norm_factor: f64,
    ) -> Option<f64> {
        let mut total_margin = 0.0;
        for stage in &self.stages {
            let mut stage_sum = 0.0;
            for tree in &stage.trees {
                let mut node_idx = 0usize;
                loop {
                    let node = tree.nodes.get(node_idx)?;
                    let feat = self.features.get(node.feature_idx)?;
                    let mut fsum = 0.0;
                    for r in feat {
                        fsum += rect_sum(ii, stride, ox + r.x, oy + r.y, r.w, r.h) * r.weight;
                    }
                    let val = (fsum * inv_area) / norm_factor;
                    let child = if val < node.threshold {
                        node.left
                    } else {
                        node.right
                    };
                    if child <= 0 {
                        let leaf_idx = (-child) as usize;
                        stage_sum += *tree.leaf_values.get(leaf_idx).unwrap_or(&0.0);
                        break;
                    }
                    node_idx = child as usize;
                }
            }
            if stage_sum < stage.threshold {
                return None;
            }
            total_margin += stage_sum - stage.threshold;
        }
        Some(total_margin)
    }
}

fn build_integral_images(gray: &[u8], w: usize, h: usize) -> (Vec<u64>, Vec<u64>, usize) {
    let stride = w + 1;
    let mut ii = vec![0u64; stride * (h + 1)];
    let mut sq = vec![0u64; stride * (h + 1)];
    for y in 0..h {
        let mut row_s = 0u64;
        let mut row_sq = 0u64;
        let src_row = y * w;
        let cur_row = (y + 1) * stride;
        let prev_row = y * stride;
        for x in 0..w {
            let v = gray[src_row + x] as u64;
            row_s += v;
            row_sq += v * v;
            ii[cur_row + x + 1] = ii[prev_row + x + 1] + row_s;
            sq[cur_row + x + 1] = sq[prev_row + x + 1] + row_sq;
        }
    }
    (ii, sq, stride)
}

#[inline]
fn rect_sum(ii: &[u64], stride: usize, x: usize, y: usize, w: usize, h: usize) -> f64 {
    let x2 = x + w;
    let y2 = y + h;
    let d = ii[y2 * stride + x2];
    let b = ii[y * stride + x2];
    let c = ii[y2 * stride + x];
    let a = ii[y * stride + x];
    ((d + a) - (b + c)) as f64
}

fn downsample_gray_bilinear(src: &[u8], sw: usize, sh: usize, dw: usize, dh: usize) -> Vec<u8> {
    let mut dst = vec![0u8; dw * dh];
    let sx_ratio = (sw as f64) / (dw as f64);
    let sy_ratio = (sh as f64) / (dh as f64);
    for dy in 0..dh {
        let sy = ((dy as f64 + 0.5) * sy_ratio - 0.5).clamp(0.0, (sh - 1) as f64);
        let y0 = sy.floor() as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let fy = sy - (y0 as f64);
        for dx in 0..dw {
            let sx = ((dx as f64 + 0.5) * sx_ratio - 0.5).clamp(0.0, (sw - 1) as f64);
            let x0 = sx.floor() as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let fx = sx - (x0 as f64);

            let p00 = src[y0 * sw + x0] as f64;
            let p10 = src[y0 * sw + x1] as f64;
            let p01 = src[y1 * sw + x0] as f64;
            let p11 = src[y1 * sw + x1] as f64;
            let v = p00 * (1.0 - fx) * (1.0 - fy)
                + p10 * fx * (1.0 - fy)
                + p01 * (1.0 - fx) * fy
                + p11 * fx * fy;
            dst[dy * dw + dx] = v.round().clamp(0.0, 255.0) as u8;
        }
    }
    dst
}

/// Lightweight motion/contrast saliency centroid fallback when no frontal face is visible.
pub fn estimate_saliency_center_x(gray: &[u8], prev_gray: Option<&[u8]>, w: usize, h: usize) -> f64 {
    if w == 0 || h == 0 || gray.len() < w * h {
        return 0.5;
    }
    let y0 = h / 6;
    let y1 = (h * 5) / 6;
    let mut sum_w = 0.0;
    let mut sum_x = 0.0;
    for y in y0..y1 {
        let row = y * w;
        for x in 1..w.saturating_sub(1) {
            let gx = (gray[row + x + 1] as f64 - gray[row + x - 1] as f64).abs();
            let motion = prev_gray
                .map(|p| (gray[row + x] as f64 - p[row + x] as f64).abs() * 1.6)
                .unwrap_or(0.0);
            let energy = gx + motion;
            if energy > 14.0 {
                sum_w += energy;
                sum_x += ((x as f64 + 0.5) / w as f64) * energy;
            }
        }
    }
    if sum_w > 1.0 {
        (sum_x / sum_w).clamp(0.15, 0.85)
    } else {
        0.5
    }
}

pub fn compute_fill_scale_and_pan_x(
    src_w: u32,
    src_h: u32,
    target_w: u32,
    target_h: u32,
    face_norm_x: f64,
) -> (f64, f64) {
    if src_w == 0 || src_h == 0 || target_w == 0 || target_h == 0 {
        return (1.0, 0.0);
    }
    // Note preview/export base fit is aspect_fit(src -> target); extra scaleX fills cover box
    let fit_scale = (target_w as f64 / src_w as f64).min(target_h as f64 / src_h as f64);
    let cover_scale = (target_w as f64 / src_w as f64).max(target_h as f64 / src_h as f64);
    let rel_scale = (cover_scale / fit_scale.max(1e-6)).max(1.0);

    let full_w = src_w as f64 * cover_scale;
    let max_pan = ((full_w - target_w as f64) * 0.5).max(0.0);
    // If subject is to the right (face_norm_x > 0.5), shift canvas left (-x) to center subject
    let desired_x = (0.5 - face_norm_x.clamp(0.0, 1.0)) * full_w;
    let clamped_x = desired_x.clamp(-max_pan, max_pan);
    (
        (rel_scale * 1000.0).round() / 1000.0,
        clamped_x.round(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_synthetic_cascade_and_computes_pan_x() {
        let xml = r#"
        <opencv_storage>
        <cascade>
          <height>20</height>
          <width>20</width>
          <stages>
            <_>
              <stageThreshold>0.5</stageThreshold>
              <weakClassifiers>
                <_>
                  <internalNodes>0 -1 0 0.01</internalNodes>
                  <leafValues>1.0 -1.0</leafValues>
                </_>
              </weakClassifiers>
            </_>
          </stages>
          <features>
            <_>
              <rects>
                <_>2 2 16 8 -1.</_>
                <_>2 10 16 8 1.</_>
              </rects>
            </_>
          </features>
        </cascade>
        </opencv_storage>"#;

        let cascade = HaarCascade::from_xml_str(xml).unwrap();
        assert_eq!(cascade.win_w, 20);
        assert_eq!(cascade.stages.len(), 1);
        assert_eq!(cascade.features.len(), 1);

        // 16:9 1920x1080 -> 9:16 1080x1920: fit width 1080 (h=607.5), fill cover scale = 3.1605
        let (scale, x_left) = compute_fill_scale_and_pan_x(1920, 1080, 1080, 1920, 0.25);
        assert!((scale - 3.16).abs() < 0.05, "scale={scale}");
        assert!(x_left > 400.0, "subject on left quarter must shift video right: {x_left}");

        let (_, x_right) = compute_fill_scale_and_pan_x(1920, 1080, 1080, 1920, 0.75);
        assert!(x_right < -400.0, "subject on right quarter must shift video left: {x_right}");

        // Symmetric clamp at extreme edge
        let (_, x_max) = compute_fill_scale_and_pan_x(1920, 1080, 1080, 1920, 1.0);
        let (_, x_zero) = compute_fill_scale_and_pan_x(1920, 1080, 1080, 1920, 0.0);
        assert_eq!(x_max, -x_zero);
    }

    #[test]
    fn parses_real_opencv_alt2_xml_if_present() {
        let scratch = Path::new(r"C:\Users\sende\.gemini\antigravity\brain\1e616954-8bec-4d9d-8bf3-65bda608e3c4\scratch\haar_test.xml");
        if !scratch.exists() {
            return;
        }
        let cascade = HaarCascade::from_xml_file(scratch).unwrap();
        assert_eq!(cascade.win_w, 20);
        assert_eq!(cascade.stages.len(), 20);
        assert!(cascade.features.len() > 1000);
    }
}
