use ratatui::style::{Color, Modifier, Style};

pub const BG: Color = Color::Rgb(7, 9, 13);
pub const SURFACE: Color = Color::Rgb(14, 17, 23);
pub const SURFACE_2: Color = Color::Rgb(20, 24, 33);
pub const SURFACE_3: Color = Color::Rgb(26, 31, 42);
pub const FG: Color = Color::Rgb(243, 245, 248);
pub const MUTED: Color = Color::Rgb(139, 147, 161);
pub const BORDER: Color = Color::Rgb(34, 38, 46);
pub const BORDER_STRONG: Color = Color::Rgb(52, 57, 66);
pub const SUCCESS: Color = Color::Rgb(34, 197, 94);
pub const WARNING: Color = Color::Rgb(251, 146, 60);
pub const DANGER: Color = Color::Rgb(239, 68, 68);
pub const INFO: Color = Color::Rgb(96, 165, 250);
pub const DANGER_SOFT: Color = Color::Rgb(46, 18, 20);
pub const DANGER_FILL: Color = Color::Rgb(185, 28, 28);
pub const BUTTON: Color = Color::Rgb(38, 44, 56);
pub const TAB_ACTIVE: Color = Color::Rgb(44, 50, 63);

pub fn base() -> Style {
    Style::new().fg(FG).bg(BG)
}

pub fn muted() -> Style {
    Style::new().fg(MUTED)
}

pub fn bold() -> Style {
    Style::new().fg(FG).add_modifier(Modifier::BOLD)
}

pub fn status_color(status: &str) -> Color {
    match status {
        "RUNNING" | "ACTIVE" | "VERIFIED" | "PAID" => SUCCESS,
        "BUILDING" | "DEPLOYING" | "GENERATING" => INFO,
        "FAILED" | "PAST_DUE" => DANGER,
        "STOPPED" | "PENDING" => WARNING,
        _ => MUTED,
    }
}
