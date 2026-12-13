"""
下載並整理「中華郵政 週六提供服務郵局(含代辦所)」名單，輸出成 CSV。

資料來源：https://www.post.gov.tw/post/internet/I_location/index.jsp?ID=190103
用法：python scripts/parse_saturday_offices.py
輸出：data/saturday_post_offices.csv

說明：
- 官網每頁 10 筆，程式會逐頁下載，每頁間隔 1 秒，避免造成網站負擔。
- 部分代辦所地址沒有寫縣市，程式會依郵遞區號前 3 碼推回縣市。
"""
import csv
import collections
import html
import re
import time
import urllib.request
from pathlib import Path

BASE = (
    "https://www.post.gov.tw/post/internet/I_location/index.jsp?topage={page}"
    "&PreRowDatas=10&city=&input2=&st_7=&st_6=1&is_night=&st_1_5=&zip6=&prsb_no="
    "&city_area=&ID=190103&post_address=&style=&keyword=&Page_Load=1"
)
OUT = Path(__file__).resolve().parent.parent / "data" / "saturday_post_offices.csv"

# 地址沒寫縣市時，用郵遞區號前 3 碼補（只列出實際遇到的）
ZIP3_CITY = {
    "312": "新竹縣", "352": "苗栗縣", "353": "苗栗縣", "424": "臺中市", "438": "臺中市",
    "636": "雲林縣", "638": "雲林縣", "643": "雲林縣", "647": "雲林縣", "649": "雲林縣",
    "845": "高雄市", "894": "金門縣", "954": "臺東縣", "959": "臺東縣", "963": "臺東縣",
}


def fetch(page):
    req = urllib.request.Request(BASE.format(page=page), headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8")


def cell(tr, cls):
    m = re.search(r'class="%s"[^>]*>(.*?)</td>' % cls, tr, re.S)
    return html.unescape(re.sub(r"<[^>]+>", " ", m.group(1))) if m else ""


def parse(text):
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", text, re.S):
        code = re.search(r'detail_code_t">([^<]*)<', tr)
        if not code:
            continue
        name = re.search(r'class="rwd-open"[^>]*>([^<]*)</a>', tr).group(1).strip()
        addr = re.sub(r"\s+", "", cell(tr, "detail_address_t"))
        hours = re.sub(r"\s+", " ", cell(tr, "detail_time_t").replace("\xa0", " ")).strip()
        zip6 = code.group(1).strip()
        m = re.match(r"(..[市縣])", addr)
        city = m.group(1) if m else ZIP3_CITY.get(zip6[:3], "")  # 其餘在 main() 補
        city = city.replace("台", "臺").replace("苗栗市", "苗栗縣")
        yield {
            "zip6": zip6,
            "name": name,
            "type": "代辦所" if "代辦" in name else "郵局",
            "tel": re.sub(r"\s", "", cell(tr, "detail_tel_t")),
            "address": addr,
            "city": city,
            "saturday": " ".join(re.findall(r"週六[^週]*", hours)).strip(),
            "all_hours": hours,
        }


def main():
    rows = {}
    page = 1
    while True:
        new = 0
        for r in parse(fetch(page)):
            key = (r["zip6"], r["name"])
            if key not in rows:
                rows[key] = r
                new += 1
        print(f"第 {page} 頁：新增 {new} 筆")
        if new == 0:
            break
        page += 1
        time.sleep(1)

    data = list(rows.values())

    # 地址沒寫縣市的，先參考同郵遞區號前 3 碼的其他郵局，再用 ZIP3_CITY 補
    zip3 = {}
    for r in data:
        if r["city"]:
            zip3.setdefault(r["zip6"][:3], r["city"])
    for r in data:
        if not r["city"]:
            r["city"] = zip3.get(r["zip6"][:3], "")

    OUT.parent.mkdir(exist_ok=True)
    with open(OUT, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(data[0].keys()))
        w.writeheader()
        w.writerows(data)

    print(f"共 {len(data)} 筆", collections.Counter(r["type"] for r in data))
    missing = [r["name"] for r in data if not r["city"]]
    if missing:
        print("以下縣市無法判斷，請補到 ZIP3_CITY：", missing)
    print(f"已輸出：{OUT}")


if __name__ == "__main__":
    main()
