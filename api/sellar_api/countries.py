"""Where people can trade from: each country's currency and usual ways to pay.

Leaves out countries under broad sanctions, which no payment partner would serve.
"""

_BY_CURRENCY = {
    "AED": "AE United Arab Emirates", "ALL": "AL Albania", "AMD": "AM Armenia", "AOA": "AO Angola",
    "ARS": "AR Argentina", "AUD": "AU Australia, KI Kiribati, NR Nauru, TV Tuvalu",
    "AZN": "AZ Azerbaijan", "BAM": "BA Bosnia and Herzegovina", "BBD": "BB Barbados",
    "BDT": "BD Bangladesh", "BHD": "BH Bahrain", "BIF": "BI Burundi", "BND": "BN Brunei",
    "BOB": "BO Bolivia", "BRL": "BR Brazil", "BSD": "BS Bahamas", "BTN": "BT Bhutan",
    "BWP": "BW Botswana", "BZD": "BZ Belize", "CAD": "CA Canada", "CDF": "CD DR Congo",
    "CHF": "CH Switzerland, LI Liechtenstein", "CLP": "CL Chile", "CNY": "CN China",
    "COP": "CO Colombia", "CRC": "CR Costa Rica", "CVE": "CV Cape Verde", "CZK": "CZ Czechia",
    "DJF": "DJ Djibouti", "DKK": "DK Denmark", "DOP": "DO Dominican Republic", "DZD": "DZ Algeria",
    "EGP": "EG Egypt", "ERN": "ER Eritrea", "ETB": "ET Ethiopia",
    "EUR": "AD Andorra, AT Austria, BE Belgium, BG Bulgaria, CY Cyprus, DE Germany, EE Estonia, "
    "ES Spain, FI Finland, FR France, GR Greece, HR Croatia, IE Ireland, IT Italy, LT Lithuania, "
    "LU Luxembourg, LV Latvia, MC Monaco, ME Montenegro, MT Malta, NL Netherlands, PT Portugal, "
    "SI Slovenia, SK Slovakia, SM San Marino, XK Kosovo",
    "FJD": "FJ Fiji", "GBP": "GB United Kingdom", "GEL": "GE Georgia", "GHS": "GH Ghana",
    "GMD": "GM Gambia", "GNF": "GN Guinea", "GTQ": "GT Guatemala", "GYD": "GY Guyana",
    "HKD": "HK Hong Kong", "HNL": "HN Honduras", "HTG": "HT Haiti", "HUF": "HU Hungary",
    "IDR": "ID Indonesia", "ILS": "IL Israel, PS Palestine", "INR": "IN India", "IQD": "IQ Iraq",
    "ISK": "IS Iceland", "JMD": "JM Jamaica", "JOD": "JO Jordan", "JPY": "JP Japan",
    "KES": "KE Kenya", "KGS": "KG Kyrgyzstan", "KHR": "KH Cambodia", "KMF": "KM Comoros",
    "KRW": "KR South Korea", "KWD": "KW Kuwait", "KZT": "KZ Kazakhstan", "LAK": "LA Laos",
    "LBP": "LB Lebanon", "LKR": "LK Sri Lanka", "LRD": "LR Liberia", "LSL": "LS Lesotho",
    "LYD": "LY Libya", "MAD": "MA Morocco", "MDL": "MD Moldova", "MGA": "MG Madagascar",
    "MKD": "MK North Macedonia", "MNT": "MN Mongolia", "MOP": "MO Macao", "MRU": "MR Mauritania",
    "MUR": "MU Mauritius", "MVR": "MV Maldives", "MWK": "MW Malawi", "MXN": "MX Mexico",
    "MYR": "MY Malaysia", "MZN": "MZ Mozambique", "NAD": "NA Namibia", "NGN": "NG Nigeria",
    "NIO": "NI Nicaragua", "NOK": "NO Norway", "NPR": "NP Nepal", "NZD": "NZ New Zealand",
    "OMR": "OM Oman", "PEN": "PE Peru", "PGK": "PG Papua New Guinea", "PHP": "PH Philippines",
    "PKR": "PK Pakistan", "PLN": "PL Poland", "PYG": "PY Paraguay", "QAR": "QA Qatar",
    "RON": "RO Romania", "RSD": "RS Serbia", "RWF": "RW Rwanda", "SAR": "SA Saudi Arabia",
    "SBD": "SB Solomon Islands", "SCR": "SC Seychelles", "SEK": "SE Sweden", "SGD": "SG Singapore",
    "SLE": "SL Sierra Leone", "SOS": "SO Somalia", "SRD": "SR Suriname", "SSP": "SS South Sudan",
    "STN": "ST São Tomé and Príncipe", "SZL": "SZ Eswatini", "THB": "TH Thailand",
    "TJS": "TJ Tajikistan", "TMT": "TM Turkmenistan", "TND": "TN Tunisia", "TOP": "TO Tonga",
    "TRY": "TR Türkiye", "TTD": "TT Trinidad and Tobago", "TWD": "TW Taiwan", "TZS": "TZ Tanzania",
    "UAH": "UA Ukraine", "UGX": "UG Uganda",
    "USD": "US United States, EC Ecuador, SV El Salvador, PA Panama, PR Puerto Rico, TL Timor-Leste, "
    "ZW Zimbabwe",
    "UYU": "UY Uruguay", "UZS": "UZ Uzbekistan", "VND": "VN Vietnam", "VUV": "VU Vanuatu",
    "WST": "WS Samoa",
    "XAF": "CM Cameroon, CF Central African Republic, CG Congo, GA Gabon, GQ Equatorial Guinea, TD Chad",
    "XCD": "AG Antigua and Barbuda, DM Dominica, GD Grenada, KN Saint Kitts and Nevis, "
    "LC Saint Lucia, VC Saint Vincent and the Grenadines",
    "XOF": "BJ Benin, BF Burkina Faso, CI Ivory Coast, GW Guinea-Bissau, ML Mali, NE Niger, "
    "SN Senegal, TG Togo",
    "YER": "YE Yemen", "ZAR": "ZA South Africa", "ZMW": "ZM Zambia",
}

# Where people mostly pay from a phone balance rather than a bank.
_MOBILE_MONEY = set(
    "BJ BF BI BW CD CG CI CM ET GA GH GM GN GW KE LR LS MG ML MW MZ NE RW SL SN SO SZ TD TG TZ UG"
    " ZM ZW BD KH PH PK".split()
)
_MOBILE_WALLET = {"CN", "IN", "ID", "VN"}

# Money that isn't counted in hundredths.
_NO_DECIMALS = set("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF".split())
_THREE_DECIMALS = set("BHD IQD JOD KWD LYD OMR TND".split())


def decimals(currency):
    return 0 if currency in _NO_DECIMALS else 3 if currency in _THREE_DECIMALS else 2


def _country(code, name, currency):
    phone = (
        ["Mobile money"] if code in _MOBILE_MONEY else ["Mobile wallet"] if code in _MOBILE_WALLET else []
    )
    return {
        "code": code,
        "name": name,
        "currency": currency,
        "pay_in": [*phone, "Bank transfer", "Card"],
        "pay_out": [*phone, "Bank transfer"],
    }


COUNTRIES = {
    entry[3:]: _country(entry[:2], entry[3:], currency)
    for currency, entries in _BY_CURRENCY.items()
    for entry in entries.split(", ")
}
COUNTRIES = dict(sorted(COUNTRIES.items()))
