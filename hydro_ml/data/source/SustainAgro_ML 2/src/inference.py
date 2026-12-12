import pandas as pd
import numpy as np
import json

from pathlib import Path
from xgboost import XGBRegressor

BASE_DIR = Path(__file__).resolve().parent.parent
MODEL_DIR = BASE_DIR / "models"

with open(MODEL_DIR / "model_config.json") as f:
    config = json.load(f)

with open(MODEL_DIR / "agronomic_ranges.json") as f:
    agronomic_ranges = json.load(f)

forecast_parameters = config["forecast_parameters"]
feature_columns = config["feature_columns"]
horizons = config["horizons"]
lags = config["lags"]
windows = config["rolling_windows"]
validity_limits = config["validity_limits"]

models = {}

for parameter in forecast_parameters:
    for horizon in horizons:

        target = f"{parameter}_target_{horizon}h"

        model = XGBRegressor()

        model.load_model(
            str(MODEL_DIR / f"{target}.json")
        )

        models[target] = model

if __name__ == "__main__":
    print("Successfully loaded models:", len(models))

def preprocess_data(data):

    data = data.copy()

    data["crop_type"] = data["crop_type"].str.strip().str.title()
    data["growth_stage"] = data["growth_stage"].str.strip().str.title()

    data = data.drop_duplicates()

    data["timestamp"] = pd.to_datetime(data["timestamp"])

    data = data.sort_values(
        ["crop_cycle_id", "timestamp"]
    ).reset_index(drop=True)

    for column in forecast_parameters:

        lower, upper = validity_limits[column]

        data[column] = pd.to_numeric(
            data[column], errors="coerce"
        )

        data.loc[
            ~data[column].between(lower, upper),
            column
        ] = np.nan

    if data.duplicated(["crop_cycle_id", "timestamp"]).any():
        raise ValueError("Conflicting timestamps detected")

    intervals = data.groupby("crop_cycle_id")["timestamp"].diff()

    if not intervals.dropna().eq(pd.Timedelta(hours=1)).all():
        raise ValueError("Hourly readings are not continuous")

    data[forecast_parameters] = data.groupby(
        "crop_cycle_id"
    )[forecast_parameters].ffill()

    return data

def generate_features(data):

    data = data.copy()

    data["hour"] = data["timestamp"].dt.hour

    data["hour_sin"] = np.sin(
        2 * np.pi * data["hour"] / 24
    )

    data["hour_cos"] = np.cos(
        2 * np.pi * data["hour"] / 24
    )

    data["crop_encoded"] = data["crop_type"].map(
        config["crop_encoding"]
    )

    data["stage_encoded"] = data["growth_stage"].map(
        config["stage_encoding"]
    )

    for column in forecast_parameters:
        for lag in lags:

            data[f"{column}_lag_{lag}"] = (
                data.groupby("crop_cycle_id")[column]
                .shift(lag)
            )

    for column in forecast_parameters:
        for window in windows:

            data[f"{column}_rolling_{window}"] = (
                data.groupby("crop_cycle_id")[column]
                .transform(
                    lambda x: x.rolling(window).mean()
                )
            )

    return data

def forecast_future(data):

    data = preprocess_data(data)
    data = generate_features(data)

    if data["crop_cycle_id"].nunique() != 1:
        raise ValueError("Provide one crop cycle at a time")

    if len(data) < config["minimum_history_readings"]:
        raise ValueError("At least 49 hourly readings are required")

    latest_data = data.tail(1)

    X_latest = latest_data[feature_columns]

    if X_latest.isnull().any().any():
        raise ValueError("Insufficient valid historical readings")

    results = []

    for horizon in horizons:

        row = {
            "Forecast_Horizon": horizon,
            "Forecast_Time": (
                latest_data["timestamp"].iloc[0]
                + pd.Timedelta(hours=horizon)
            )
        }

        for parameter in forecast_parameters:

            target = f"{parameter}_target_{horizon}h"

            prediction = models[target].predict(X_latest)[0]

            if parameter == "ppfd":
                prediction = max(0, prediction)

            row[parameter] = float(prediction)

        results.append(row)

    return pd.DataFrame(results)

recommendation_actions = {
    "air_temperature_c": (
        "Increase temperature",
        "Activate cooling"
    ),
    "relative_humidity_pct": (
        "Increase humidity",
        "Reduce humidity"
    ),
    "ph": (
        "Increase pH",
        "Reduce pH"
    ),
    "ec_ms_cm": (
        "Review nutrient concentration",
        "Review nutrient dilution"
    ),
    "water_temperature_c": (
        "Increase water temperature",
        "Reduce water temperature"
    ),
    "ppfd": (
        "Increase light intensity",
        "Reduce light intensity"
    ),
    "co2_ppm": (
        "Increase CO2 concentration",
        "Reduce CO2 concentration"
    )
}
def generate_recommendations(predictions, crop, stage):

    results = []

    for _, row in predictions.iterrows():

        for parameter in forecast_parameters:

            lower, upper = agronomic_ranges[crop][stage][parameter]

            value = row[parameter]
            hour = row["Forecast_Time"].hour

            if lower > upper:
                status = "Invalid reference range"
                action = "Verify agronomic requirements"

            elif pd.isna(value):
                status = "Unavailable"
                action = "Check prediction availability"

            elif parameter == "ppfd" and not (7 <= hour < 18):
                status = "Nighttime"
                action = "No daylight adjustment required"

            elif value < lower:
                status = "Below optimal"
                action = recommendation_actions[parameter][0]

            elif value > upper:
                status = "Above optimal"
                action = recommendation_actions[parameter][1]

            else:
                status = "Optimal"
                action = "No adjustment required"

            results.append({
                "Crop": crop,
                "Growth Stage": stage,
                "Horizon": row["Forecast_Horizon"],
                "Forecast Time": row["Forecast_Time"],
                "Parameter": parameter,
                "Predicted Value": round(value, 2),
                "Required Min": lower,
                "Required Max": upper,
                "Status": status,
                "Recommendation": action
            })

    return pd.DataFrame(results)

if __name__ == "__main__":

    print("Successfully loaded models:", len(models))

    data = pd.read_csv(
        BASE_DIR / "data" / "SustainAgro_Hydroponics_Raw.csv"
    )
    data = data[data["crop_cycle_id"] == "CAP_02"]

   

    predictions = forecast_future(data)

    latest = preprocess_data(data).iloc[-1]

    recommendations = generate_recommendations(
        predictions,
        latest["crop_type"],
        latest["growth_stage"]
    )

    required_actions = recommendations[
        recommendations["Status"].isin([
            "Below optimal",
            "Above optimal",
            "Invalid reference range",
            "Unavailable"
        ])
    ]

    print("\nFuture Predictions:")
    print(predictions.round(2).to_string(index=False))

    print("\nRequired Actions:")
    print(required_actions.to_string(index=False))