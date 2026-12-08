"""EAN-13 validation and formatting utilities."""


def normalize_gtin(value) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() == "nan":
        return None
    if text.endswith(".0"):
        text = text[:-2]
    digits = "".join(ch for ch in text if ch.isdigit())
    if not digits:
        return None
    return digits.zfill(13)[-13:]


def calc_check_digit(gtin12: str) -> int:
    total = 0
    for i, ch in enumerate(gtin12):
        n = int(ch)
        total += n * (1 if i % 2 == 0 else 3)
    return (10 - (total % 10)) % 10


def validate_ean13(gtin: str) -> tuple[bool, str]:
    normalized = normalize_gtin(gtin)
    if not normalized:
        return False, "EAN 不能为空"
    if len(normalized) != 13:
        return False, f"EAN 必须为 13 位，当前为 {len(normalized)} 位"
    if not normalized.isdigit():
        return False, "EAN 只能包含数字"
    expected = calc_check_digit(normalized[:12])
    actual = int(normalized[12])
    if expected != actual:
        return False, f"校验位错误：期望 {expected}，实际 {actual}"
    return True, normalized


def _digits_only(value: str) -> str:
    return "".join(ch for ch in str(value) if ch.isdigit())


def build_ean13(prefix: str, item_code: str = "") -> str:
    """根据 7 位号段 + 5 位商品码生成完整 EAN-13。"""
    digits = _digits_only(prefix)
    item_digits = _digits_only(item_code)

    if len(digits) == 13:
        valid, msg = validate_ean13(digits)
        if not valid:
            raise ValueError(msg)
        return msg

    if len(digits) == 12:
        return digits + str(calc_check_digit(digits))

    if len(digits) < 7:
        raise ValueError("号段至少需要 7 位数字")

    prefix7 = digits[:7]
    if item_digits:
        item5 = item_digits.zfill(5)[-5:]
    elif len(digits) >= 12:
        item5 = digits[7:12]
    else:
        raise ValueError("请提供 5 位商品编码")

    gtin12 = prefix7 + item5
    return gtin12 + str(calc_check_digit(gtin12))


def parse_segment_parts(prefix: str, item_code: str = "") -> tuple[str, str]:
    digits = _digits_only(prefix)
    item_digits = _digits_only(item_code)

    if len(digits) == 12:
        return digits[:7], digits[7:12]
    if len(digits) == 13:
        return digits[:7], digits[7:12]
    if len(digits) < 7:
        raise ValueError("号段至少需要 7 位数字")

    prefix7 = digits[:7]
    if item_digits:
        return prefix7, item_digits.zfill(5)[-5:]
    if len(digits) > 7:
        return prefix7, digits[7:12].ljust(5, "0")[-5:]
    raise ValueError("请提供 5 位商品编码")
